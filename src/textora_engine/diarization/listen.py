"""
Runs the speaker models in a process of their own.

Opening them stops all of Python for several seconds, so inside the server no page would load and no video would play
meanwhile. A process also gives its memory back, and the server keeps running if it crashes.
"""

import os
from pathlib import Path
import subprocess
import sys
from typing import Any, Callable, List

from textora_engine.diarization.model import SpeakerModels
from textora_engine.exceptions import SpeechModelUnavailableError

MODELS_NOT_OPENED = 3
_PROGRESS = "progress "


class ListeningProcess:
    def __init__(self, models: SpeakerModels):
        self._models = models

    def listen(self, path: Path, on_progress: Callable[[float], None] = lambda done: None) -> Any:
        """Like VoiceModel.listen. The process ends when on_progress raises an error."""
        import numpy as np

        path = Path(path).resolve()
        result = path.with_suffix(".speakers.npy")
        # Without the window and the Ctrl+C of the server, and after everything else that needs the processor
        options: dict = (
            {"creationflags": subprocess.CREATE_NO_WINDOW | subprocess.BELOW_NORMAL_PRIORITY_CLASS}
            if sys.platform == "win32" else {"start_new_session": True}
        )
        process = subprocess.Popen(
            [sys.executable, "-m", __name__, *(str(p) for p in (*self._models, path, result))],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace",
            # So that it always finds this copy of Textora
            cwd=Path(__file__).parents[2], **options,
        )
        messages: List[str] = []
        try:
            assert process.stdout
            for line in process.stdout:
                if line.startswith(_PROGRESS):
                    on_progress(float(line[len(_PROGRESS):]))
                else:
                    messages = [*messages[-20:], line]
            code = process.wait()
            if code == MODELS_NOT_OPENED:
                raise SpeechModelUnavailableError(f"The speaker models could not be opened: {''.join(messages)}")
            if code:
                raise RuntimeError(f"The speakers could not be found (code {code}): {''.join(messages)}")
            return np.load(result)
        finally:
            process.kill()
            process.wait()
            if process.stdout:
                process.stdout.close()
            result.unlink(missing_ok=True)


def main(turns: str, voices: str, path: str, result: str) -> int:
    import numpy as np

    from textora_engine.diarization.voices import VoiceModel

    if hasattr(os, "nice"):
        os.nice(10)
    try:
        model = VoiceModel(SpeakerModels(Path(turns), Path(voices)))
    except Exception as e:
        # For example a damaged file, or too little memory
        print(e, flush=True)
        return MODELS_NOT_OPENED
    # When the server is gone nobody reads this, and the error ends the process
    np.save(result, model.listen(Path(path), lambda done: print(f"{_PROGRESS}{done:.4f}", flush=True)))
    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))

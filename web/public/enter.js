// Runs before the front page is drawn. People who have used the app go straight to it,
// and so do links to a video from before the app moved to /app/. "About Textora" (/?about) always stays here.
(() => {
  let used = false;
  try {
    used = localStorage.getItem("textora-used") === "1";
  } catch {
    // Without storage the front page is simply shown each time
  }
  const video = location.hash.startsWith("#/");
  if (video || (used && !location.hash && !new URLSearchParams(location.search).has("about"))) {
    location.replace(`/app/${video ? location.hash : ""}`);
  }
})();

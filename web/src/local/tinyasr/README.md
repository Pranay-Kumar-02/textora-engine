# TinyASR in Textora

This folder is licensed under the GNU General Public License, version 3 or later, see [LICENSE](LICENSE). The rest of Textora is under the MIT license.

- `tinyasr*.wasm` are unchanged from the folder `web/` of [dkaraush/tinyasr](https://github.com/dkaraush/tinyasr/tree/39021c5372df3d311c9968583c60331e03ab097b) at commit `39021c5372df3d311c9968583c60331e03ab097b`. Their source code and the script that builds them (`web/build.sh`) are in that commit.
- The `.ts` files are written for Textora and follow the example page there.
- The models are downloaded by the visitor's browser from [TelegramMessenger/TinyASR](https://huggingface.co/TelegramMessenger/TinyASR), under the same license.

Only the public website contains these files. The Textora that people install does not. Because the website contains them, the website as a whole is published under the GPL, version 3 or later.

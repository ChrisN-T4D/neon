# CAD on a paired PC (CadQuery)

`cadtool.py` builds a CadQuery part script and prints ONE JSON object: validity, solid count, volume, bounding box,
holes/bosses (cylindrical faces with diameter and centers), warnings, and the files written (STL, STEP, a 3-view preview PNG).
It is made for a text-only assistant.

## Set up (once, on the PC)
1. Pair the PC in Settings > Devices and start its Neon node (see `app/devices/agents/node/README.md`).
2. Make the CAD folder, for example `C:\Users\you\cad`, and copy `cadtool.py` and `parts\` into it.
3. In that folder: `py -3.12 -m venv .venv`, then `.venv\Scripts\python -m pip install cadquery ocp_vscode`.
4. Switch the CAD module on (`./neon addons`) and tell Neon where it is, in `config/modules.json` (setup never rewrites that file):
   `{ "cad": { "device": "<the PC's name>", "dir": "C:\\Users\\you\\cad" } }`, then `./neon restart`.

## How Neon uses it
- `cad_build` (action build | params | list) runs `cadtool.py` through the node's `run` operation; every argument is checked
  so nothing reaches PowerShell unquoted.
- `cad_look` sends the last preview to the local vision model and returns its description (the image stays on your machines).
- Part scripts are written with `write_file` to `<dir>\parts\<name>.py`. Contract: leave the finished shape in `result`;
  `cq` and `math` are preloaded; `param("width", 40)` makes a number adjustable with `--set width=60`.
- The preview's base64 must stay under the node's 120000-character output cap (about 88 KB).
- Run by hand: `<dir>\.venv\Scripts\python.exe <dir>\cadtool.py build example-bracket --set width=60`

# Autodesk Fusion 360 Web CAD Clone

Webový 3D CAD/CAM klon inspirovaný rozhraním Autodesk Fusion 360 (Light UI), příkazovým řádkem AutoCADu (`F2`) a parametrickou časovou osou.

## Spuštění
- **GitHub Pages:** Zapněte v repozitáři *Settings → Pages → Branch: main / root*.
- **Lokálně:** Spusťte v lokální složce HTTP server (např. `npx serve .` nebo `python -m http.server 8080`).

## Hlavní zkratky a příkazy
- `S` – plovoucí okno zkratek u kurzoru
- `E` – vysunutí (`Extrude`)
- `L` / `R` / `C` – úsečka, obdélník, kružnice v režimu 2D náčrtu
- `F` – zaoblení hran (`Fillet`)
- `M` – posun přes `TransformControls`
- `I` – měření vzdáleností v `mm`
- `F2` – AutoCAD příkazový řádek (`BOX`, `CYLINDER`, `EXTRUDE`, `FILLET`, `SHELL`, `CUT`, `DELETE`)

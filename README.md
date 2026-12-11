# Horology Cluster (`szs_horology`)

Aplikacja dla iDrive 7 (MGU), która zakrywa zegary (KOMBI) własnym, zegarmistrzowskim panelem: stalowe koperty,
gilosz, odsłonięte koła zębate i wskazówki z cieniem. Rysuje się przez usługę **cluster-render**
(`robertnisipeanu/idrive-apps`) na pełnym panelu 1920×720. Budowana z myślą o X5 xDrive45e (G05, PHEV).

![Podgląd panelu przy 214 km/h i 7300 obr./min, D3](docs/preview.png)

*Podgląd wygenerowany na komputerze (`tools/horology-art/make-art.mjs`) przy wartościach demonstracyjnych.*

## Co pokazuje

| Tarcza | Skala | Źródło |
|---|---|---|
| Środek, lewa duża: prędkość | 0–260 km/h, cyfrowo prędkość i bieg | `Vehicle2.statusCarSpeed2`, bieg z `VehicleInformation` |
| Środek, prawa duża: obroty | 0–8 tys. obr./min, cyfrowo obroty (co 10) i tryb jazdy | obroty z kit (`Car`), tryb z `FES` |
| Prawy róg: moc silnika | 0–300 kW | moment (kit `Car`) × obroty / 9549, nigdy poniżej 0 |
| Prawy róg: e-motor | 0–80 (napęd), do −30 (rekuperacja) | `Efficiencytainment2.statusPowerRelativHybrid` |
| Lewy róg, małe tarcze | olej i płyn chłodzący 50–130 °C, bateria HV 0–100 %, paliwo 0–100 % | temperatury z kit (`Car`), `Efficiencytainment2.statusChargeOfBatteryHybrid`, `KombiIF.statusRangeTankStatus` |

**Styl do wyboru** (Look → Style): *Watch* (domyślny: stalowe wskazówki, pomarańczowa strefa obrotów, rubiny),
*BMW* (pomarańczowo-czerwone wskazówki, czerwona strefa, płyta ze szczotkowanego aluminium, stalowe kapsle
zamiast rubinów, cienka podświetlona linia w skalach) albo *Dark* (te same elementy w ciemnym grafitowym metalu, czerwone
wskazówki i strefa obrotów, niebieskie podświetlenie skal i niebieskie kapsle). Na dole między dużymi tarczami logo M
(we wszystkich stylach; znak BMW, dodany na życzenie właściciela).

**Układ:** dwie duże tarcze (prędkość i obroty) stoją blisko siebie na środku, dwie mniejsze po bokach. Wszystkie omijają
wcięcie BMW u góry, pole „P” i kontrolkę hamulca postojowego, a test w `hybrid.test.js` to sprawdza. **Okienko biegów BMW
zostaje przezroczyste** (x 1374–1480, y 636–720), więc widać w nim wskaźnik biegów. Czarne pole, które pojawiało się na
prawej dużej tarczy, to zabezpieczenie zegarów: BMW włącza je, gdy jakaś aplikacja zakryje okienko biegów. Ustalił to
[Cockpit+](https://github.com/Hyperionism/idrive7-cockpit-plus) (`shared/visible.js`). Z okienkiem czarne pole nie
powinno się pojawiać; do sprawdzenia w aucie.

![Styl BMW](docs/preview-bmw.png)

*Styl BMW narysowany przez shader aplikacji (`shader_check`).*

![Styl Dark](docs/preview-dark.png)

*Styl Dark, również z shadera aplikacji.*

**Tło do wyboru** (Look → Background): *Steel collars* (domyślne, każda tarcza w polerowanym kołnierzu z cieniem)
albo *Black* (same okrągłe tarcze na ciemnym tle). Styl i tło można łączyć dowolnie. Zmiana w trakcie jazdy przebudowuje nakładkę od nowa;
każde połączenie mieści się w budżecie pamięci renderera (do 4,6 MiB z 5 MiB).

Brak wartości oznacza brak wskazówki. Aplikacja nigdy nie parkuje wskazówki na zerze i nie wymyśla wartości.

## Status: niesprawdzone na aucie

- **Nic z tej aplikacji nie było uruchomione w aucie.** Testy przechodzą na komputerze (139 testów jednostkowych i
  przepływu oraz `shader_check` w WebGL1 / GLSL ES 1.00), ale shadera nie da się sprawdzić bez prawdziwego KOMBI.
- Koła zębate stoją w miejscu. Animacja jest odłożona do kolejnej wersji.
- Skale są tylko metryczne: km/h, °C i kW.
- Skalowanie SoC (surowa wartość / 2, jak w Eco Quest) i poziomu paliwa (litry / 69 l zbiornika) **nie jest
  zweryfikowane** na X5 45e.
- Pamięć renderera: 4 745 120 B (ok. 4,5 MiB) z budżetu 5 MiB, przy 16 MiB wspólnych dla wszystkich aplikacji.

## Instalacja (przez MGU Store, gdy będziesz gotów)

1. W Store zainstaluj najpierw **cluster-render** z `robertnisipeanu/idrive-apps`.
2. Store → Settings → **Add source** → `SzymonStach19/horology-cluster` → zainstaluj **Horology Cluster**.
3. Aplikacja startuje z **wyłączoną nakładką**. Włączasz ją na stronie Home („Cover the cluster”). Domyślnie pokazuje
   się w trybie Sport i wyżej.

Przed pierwszą jazdą przeczytaj [apps/szs_horology/README.md](apps/szs_horology/README.md), sekcję *Safety*.
Najważniejsze: nigdy nie zabijaj aplikacji ani MainApp ręcznie (3 awarie w ~30 s kasują wszystkie aplikacje), a
aplikację, która się wysypała, usuń przez Store zamiast instalować ponownie. Awaryjne wyłączenie: Home → Cover off,
plik `DISABLE` w folderze danych aplikacji albo Store → Remove.

## Testy (na komputerze, bez auta)

```bash
node test/run.js
```

```bash
NODE=/ścieżka/do/node8 tools/check.sh
```

```bash
PLAYWRIGHT=/ścieżka/do/playwright/index.mjs node test/szs_horology/shader_check.mjs
```

`shader_check` kompiluje shadery w headless Chromium, liczy uniformy i samplery i rysuje warstwę z prawdziwą grafiką do
`test/szs_horology/out/dials.png`.

## Grafika

Tło, wskazówki i cyfry są generowane z `tools/horology-art/art.html` do `apps/szs_horology/art/art.json`:

```bash
PLAYWRIGHT=/ścieżka/do/playwright/index.mjs node tools/horology-art/make-art.mjs
```

Strona ładuje czcionkę Barlow Semi Condensed z Google Fonts, więc generator potrzebuje sieci. Bez czcionki przerywa
pracę. Ten sam kod daje ten sam plik (stałe ziarno szumu). Generator tworzy wszystkie trzy style z oboma tłami i zapisuje też `docs/preview.png`.

## Pochodzenie i licencje

Szkielet aplikacji (bezpieczniki, dead-man switch, budowanie warstw krok po kroku, strona Safety, wzorzec testowy)
pochodzi z M Track Cluster z [pinguinooo/idrive7-apps](https://github.com/pinguinooo/idrive7-apps) (MIT). Tarcze,
shader i grafika są nowe.

Kod aplikacji i kit: MIT (`LICENSE`, `kit/LICENSE`). `cluster_render_client.js`: MPL-2.0 (Robert Nisipeanu), patrz
`apps/szs_horology/NOTICE`. Cyfry i opisy tarcz są zrasteryzowane z Barlow Semi Condensed (SIL OFL 1.1).

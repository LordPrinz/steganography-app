# Raport z testów oprogramowania: Steganography App

**Przedmiot testów:** aplikacja webowa do steganografii w obrazach (metody LSB, DCT Koch–Zhao, Haar DWT + QIM) z laboratorium odporności na ataki (JPEG, skalowanie, rozmycie).
**Wersja:** commit `8bcbc0f` (gałąź `main`), stan na 10.12.2026.
**Środowisko lokalne:** Linux (WSL2), Bun 1.4.4, PostgreSQL 17, Redis 8, RustFS (S3) w Dockerze.
**Środowisko CI:** GitHub Actions, `ubuntu-latest`, te same usługi jako service containers.

---

## 1. Podsumowanie

| Wskaźnik                                             | Wynik                                                         |
| ---------------------------------------------------- | ------------------------------------------------------------- |
| Testy automatyczne (unit + integracyjne)             | **2319** w **103** plikach                                    |
| Zaliczone / niezaliczone / pominięte                 | **2291 / 0 / 28**                                             |
| Liczba asercji (`expect()`)                          | **142 915**                                                   |
| Czas wykonania całego zestawu                        | ok. 3 min (186–208 s)                                         |
| Pokrycie kodu: funkcje / linie                       | **95,59 % / 95,67 %** (163 pliki)                             |
| Testy E2E (Playwright)                               | 2 scenariusze, 13 kroków; zielone w CI                        |
| Testy natywne C (ASan + UBSan)                       | 7 jąder × (przypadki poprawne + błędne): **zaliczone**        |
| Kontrola typów (`tsc` strict, 4 aplikacje)           | **0 błędów**                                                  |
| Analiza statyczna (Biome)                            | 0 błędów w kodzie z repozytorium, 4 ostrzeżenia, 5 informacji |
| Przebiegi CI (cała historia)                         | 174: 158 sukces, 7 porażek, 9 anulowanych                     |
| **Błędy znalezione i naprawione w trakcie projektu** | **44** (40 w przeglądach i testach w PR + 4 wykryte przez CI) |
| Krytyczne / wysokie / średnie / niskie               | 1 / 14 / 23 / 6                                               |
| Błędy otwarte w kodzie produkcyjnym                  | **0** (5 drobnych uwag jakościowych, sekcja 6)                |

Wniosek: aplikacja przechodzi wszystkie testy automatyczne na każdym poziomie. Największa grupa znalezionych błędów (41 %) to błędy bezpieczeństwa. Wykryto je głównie dzięki celowemu przeglądowi bezpieczeństwa i dedykowanemu zestawowi testów ataków (`security.test.ts`). Najsłabiej przetestowana warstwa to komponenty React: logikę frontu pokrywają testy jednostkowe, a same widoki tylko test E2E.

---

## 2. Zakres i strategia testów

### 2.1. Testowane komponenty

| Moduł                   | Odpowiedzialność                                         | Liczba testów | Udział |
| ----------------------- | -------------------------------------------------------- | ------------: | -----: |
| `packages/stego-engine` | metody steganograficzne, ramka danych, ECC, metryki      |           897 | 38,7 % |
| `apps/api`              | HTTP API: auth, obrazy, operacje, klucze, eksperymenty   |           548 | 23,6 % |
| `packages/native`       | jądra pikseli w C wołane przez FFI                       |           210 |  9,1 % |
| `apps/web`              | logika frontendu (klient API, walidacje, formatowanie)   |           179 |  7,7 % |
| `packages/db`           | migracje, repozytoria SQL, kolejka zadań                 |           137 |  5,9 % |
| `apps/worker`           | kolejka zadań, kodowanie/dekodowanie w tle, laboratorium |           115 |  5,0 % |
| `packages/image-io`     | kodek PNG, ataki (JPEG, resize, blur)                    |            67 |  2,9 % |
| `packages/kv`           | Redis: szyfrowanie AEAD, przekazanie wiadomości, wake-up |            51 |  2,2 % |
| `packages/contracts`    | schematy Zod współdzielone przez API i web               |            36 |  1,6 % |
| `tools/bench`           | CLI benchmarku odporności, testy regresji                |            34 |  1,5 % |
| `scripts/*`             | konwencje gita, publikacja wiki                          |            24 |  1,0 % |
| `packages/storage`      | magazyn obiektów S3 i fake w pamięci                     |            21 |  0,9 % |
| **Razem**               |                                                          |      **2319** |  100 % |

Kod testów to **19 282** linie wobec **21 079** linii kodu produkcyjnego (stosunek **0,91 : 1**).

### 2.2. Poziomy testów (piramida)

```
                 ┌──────────────┐
                 │  E2E (2)     │  Playwright, prawdziwa przeglądarka, cały system
               ┌─┴──────────────┴─┐
               │ Bezpieczeństwa   │  security.test.ts: IDOR, CSRF, JWT, upload, rate limit
             ┌─┴──────────────────┴─┐
             │ Integracyjne         │  Postgres, Redis, S3 (prawdziwe usługi w Dockerze)
           ┌─┴──────────────────────┴─┐
           │ Kontraktowe / regresji   │  wspólne kontrakty metod, repozytoriów i ataków
         ┌─┴──────────────────────────┴─┐
         │ Jednostkowe (TS + C)         │  bun:test, testy jąder C z sanitizerami
         └──────────────────────────────┘
   + analiza statyczna: Biome (lint/format), TypeScript strict, clang-format
```

| Rodzaj testu     | Narzędzie                             | Co sprawdza                                                                                                                                                                                   |
| ---------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Jednostkowe      | `bun:test`                            | pojedyncze funkcje: osadzanie/odczyt bitów, kodeki ECC, PSNR/SSIM/BER, parsowanie, formatowanie                                                                                               |
| Natywne C        | `sanitize.c` + ASan/UBSan             | 7 jąder (color, png, lsb, blur, metrics, dct, dwt), każde z przypadkami poprawnymi i błędnymi; wycieki, przepełnienia, UB                                                                     |
| Kontraktowe      | `describeMethodContract` i in.        | każda metoda stego spełnia ten sam kontrakt; repozytoria w pamięci i w Postgresie zachowują się identycznie                                                                                   |
| Integracyjne     | Postgres / Redis / S3                 | migracje, kolejka zadań z dzierżawą, przekazywanie zaszyfrowanej wiadomości przez Redis, pełny przebieg API → worker                                                                          |
| Bezpieczeństwa   | `apps/api/src/security.test.ts`       | atak na całe API dwoma użytkownikami i surowymi requestami (szczegóły w 3.3)                                                                                                                  |
| Regresji jakości | `tools/bench/test/regression.test.ts` | progi BER z ADR-ów, np. Koch–Zhao przenosi wiadomość przez JPEG 75 bez przekłamanego bitu, z Hammingiem (7,4) przez JPEG 50                                                                   |
| End-to-end       | Playwright (`tools/e2e`)              | rejestracja → upload → kodowanie LSB → pobranie bajt w bajt → dekodowanie (wybrana metoda i auto) → laboratorium → historia; brak naruszeń CSP; przekazanie obrazu między dwoma użytkownikami |
| Statyczne        | Biome, `tsc`, clang-format            | styl, nieużywane zmienne, typy, formatowanie C                                                                                                                                                |

### 2.3. Automatyzacja (CI)

Każdy pull request i każdy push na `main` uruchamia w GitHub Actions 8 niezależnych zadań: **Conventions** (nazwa gałęzi i tytuł PR), **Lint**, **Typecheck**, **Test** (`bun test --coverage` z prawdziwymi Postgres, Redis i RustFS), **Native** (formatowanie i sanitizery C), **E2E (Playwright)**, **Build web** i **Docker images**. Scalenie wymaga zielonego CI. Dodatkowo hooki Husky sprawdzają konwencje lokalnie przed commitem, a Dependabot co tydzień aktualizuje zależności, które przechodzą przez ten sam pipeline.

---

## 3. Dobór danych i przypadków testowych

### 3.1. Zastosowane techniki projektowania testów

| Technika                                | Przykład z projektu                                                                                                                                                                                                             |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Wartości brzegowe**                   | wiadomość równa pojemności obrazu (`capacityBits`) i o 1 bit dłuższa; dokładnie `MAX_MESSAGE_BYTES` (64 KiB) i 1 bajt więcej; limit uploadu 10 MiB; obraz 4096 × 4096; krok kwantyzacji DWT ograniczony do 255; pusta wiadomość |
| **Klasy równoważności**                 | obrazy: szum, gradient, jednolite i nasycone (piksele 0/255); 6 konfiguracji metod (3 metody × z ECC i bez)                                                                                                                     |
| **Deterministyczne dane losowe**        | generator `noiseImage` oparty na xorshift32 ze stałym ziarnem, więc wynik nie zależy od szczęścia, a błąd da się powtórzyć                                                                                                      |
| **Testy negatywne / zgadywanie błędów** | uszkodzony PNG, ucięty obraz, przekłamane bity, za krótkie słowa kodowe ECC, 50 złych kluczy, które nigdy nie mogą zwrócić wiadomości                                                                                           |
| **Testy parametryczne**                 | 92 użycia `test.each` / `describe.each`; ten sam zestaw uruchamiany na backendach: pamięć, Redis, Postgres                                                                                                                      |
| **Przejścia stanów**                    | cykl życia klucza: wydanie → rotacja → unieważnienie → ponowne wydanie; tokeny: login → refresh → ponowne użycie refresh tokenu → unieważnienie                                                                                 |
| **Współbieżność**                       | 120 równoległych prób logowania z różnych IP daje dokładnie 30 prób hasła; równoległe wydanie klucza daje dokładnie jedno 201                                                                                                   |
| **Wstrzykiwanie awarii**                | Redis niedostępny (zachowanie fail-open zgodne z ADR 0003), utracona odpowiedź przy wydaniu klucza, kolizja hashy, błąd bazy po udanym zadaniu                                                                                  |
| **Testy mutacyjne (ręczne)**            | usunięcie porównania `iat` w `authenticate` albo zapisu znacznika w `refresh` musi wywrócić testy (PR #102)                                                                                                                     |
| **Testy odporności**                    | macierz metoda × atak × obraz w `tools/bench`; progi BER zapisane w ADR-ach pilnują, by zmiana nie pogorszyła tego, co metoda przetrwa                                                                                          |

### 3.2. Przykładowe przypadki testowe silnika steganograficznego

| ID    | Przypadek                                 | Dane wejściowe                  | Oczekiwany wynik                      | Wynik |
| ----- | ----------------------------------------- | ------------------------------- | ------------------------------------- | :---: |
| TC-01 | Wiadomość dokładnie na granicy pojemności | szum 512², `capacityBits` bitów | odczyt identyczny bit w bit           |  ✅   |
| TC-02 | Wiadomość o 1 bit za długa                | `capacityBits + 1`              | odrzucenie z błędem                   |  ✅   |
| TC-03 | `extract(n)` jest prefiksem `extract(m)`  | n < m                           | prefiks zgodny                        |  ✅   |
| TC-04 | Osadzanie nie modyfikuje wejścia          | dowolny obraz                   | wejście niezmienione, te same wymiary |  ✅   |
| TC-05 | Dekodowanie poprawnym kluczem             | 6 konfiguracji metod            | oryginalna wiadomość                  |  ✅   |
| TC-06 | Dekodowanie złym kluczem                  | 50 losowych kluczy              | nigdy nie zwraca wiadomości           |  ✅   |
| TC-07 | Lekkie uszkodzenie z korekcją błędów      | przekłamane bity + Hamming(7,4) | wiadomość odtworzona                  |  ✅   |
| TC-08 | Koch–Zhao po kompresji JPEG 75            | 8 obrazów naturalnych           | BER = 0                               |  ✅   |
| TC-09 | Uszkodzona struktura PNG                  | ucięte / zmienione chunki       | `InvalidImageError`, brak awarii      |  ✅   |
| TC-10 | Nakładające się bufory w jądrze DCT (C)   | wskaźniki na wspólną pamięć     | odrzucenie, brak UB pod ASan          |  ✅   |

### 3.3. Przypadki testowe bezpieczeństwa

| Obszar              | Dane testowe                                                                                                                                                                                                                                         | Wynik |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---: |
| IDOR                | zasoby użytkownika B żądane przez A: obrazy, operacje, eksperymenty, klucze, sfałszowane kursory, błędne ID                                                                                                                                          |  ✅   |
| CSRF                | każda trasa zmieniająca stan × **11** złych nagłówków Origin: brak, `null`, obca domena, subdomena, inny port, https zamiast http, prefiks, ukośnik na końcu, wielkie litery, sam Referer, sam `Sec-Fetch-Site`; plus dowód, że nic się nie zmieniło |  ✅   |
| Manipulacja tokenem | zmieniony payload lub podpis, `alg: none`, zły sekret, wygasły token, złe typy claimów, nadużycie refresh tokenu                                                                                                                                     |  ✅   |
| Złośliwy upload     | pliki niebędące obrazami, poligloty, nagłówki PNG/JPEG/WebP kłamiące o rozmiarze, przekroczenie limitu pikseli i 10 MiB, wrogie nazwy plików                                                                                                         |  ✅   |
| Limity zapytań      | rejestracja, login (IP, e-mail+IP, konto), refresh, upload, encode, decode, eksperyment, klucze                                                                                                                                                      |  ✅   |
| Wyciek danych       | po kodowaniu i dekodowaniu ani wiadomość, ani klucz (base64, base64url, hex) nie występują w żadnym wierszu Postgresa, odpowiedzi API, logu, kluczu ani wartości Redis                                                                               |  ✅   |

---

## 4. Wyniki wykonania testów (10.12.2026)

### 4.1. Testy jednostkowe i integracyjne

Uruchomione poleceniem `bun test --coverage` z ustawionymi `TEST_DATABASE_URL`, `TEST_REDIS_URL` i `TEST_S3_*` (osobna baza `stego_test`, osobny bucket `stego-test`, osobna baza Redis), tak jak w CI.

```
 2291 pass
 28 skip
 0 fail
 142915 expect() calls
Ran 2319 tests across 103 files. [185.99s]
```

**Pominięte testy (28) są pominięte celowo, to nie są błędy:**

- 27 w `codec.test.ts`: test „limitu długości wiadomości” ma sens tylko dla metod, które mieszczą 64 KiB w obrazie 512 × 512. Koch–Zhao (1 bit na blok 8 × 8) ma za małą pojemność, więc dla jego wariantów test jest wyłączony warunkiem `test.if(holdsLimit)`. Przypadek sfałszowanej ramki dla tej metody nadal się wykonuje.
- 1 w `packages/db/src/operations.test.ts`: test mikrosekund w kursorze dotyczy tylko Postgresa, a fake w pamięci przechowuje milisekundy (jak `Date` w JS).

### 4.2. Pokrycie kodu

| Miara   | Wynik       |
| ------- | ----------- |
| Funkcje | **95,59 %** |
| Linie   | **95,67 %** |

Pliki o najniższym pokryciu linii:

| Plik                                   |  Linie | Funkcje | Komentarz                                        |
| -------------------------------------- | -----: | ------: | ------------------------------------------------ |
| `apps/web/src/hooks/use-cooldown.ts`   | 21,7 % |  50,0 % | hook Reacta; testowana jest tylko czysta logika  |
| `apps/web/src/hooks/use-operation.ts`  | 29,4 % |   0,0 % | polling statusu; pokryty wyłącznie przez E2E     |
| `packages/db/src/index.ts`             | 34,8 % |   0,0 % | punkt wejścia (eksporty i fabryka puli)          |
| `apps/web/src/hooks/use-session.ts`    | 42,9 % |  66,7 % | hook Reacta                                      |
| `packages/native/build.ts`             | 48,1 % |  66,7 % | skrypt budujący; ścieżki dla innych kompilatorów |
| `apps/web/src/hooks/use-experiment.ts` | 51,9 % |  75,0 % | hook Reacta                                      |
| `apps/web/src/lib/key-api.ts`          | 62,5 % |  16,7 % | cienkie wrappery na endpointy kluczy             |

Poza raportem pokrycia jest **63 plików `.tsx`** (ok. 7,4 tys. linii komponentów React), których testy jednostkowe w ogóle nie ładują. Sprawdza je tylko test E2E.

### 4.3. Pozostałe kontrole

| Kontrola                   | Wynik lokalny                                                                                       | Wynik w CI (ostatni przebieg na `main`) |
| -------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `bun run typecheck`        | ✅ 0 błędów (api, web, worker, bench)                                                               | ✅                                      |
| `bun run native:sanitize`  | ✅ „sanitize: all checks passed”                                                                    | ✅                                      |
| `biome ci .`               | ✅ dla plików z repozytorium (4 ostrzeżenia); ❌ tylko przez nieśledzony plik `PYTANIA-FRONTEND.md` | ✅                                      |
| `bun run e2e` (Playwright) | ⚠️ nie uruchomiono: w WSL brakuje biblioteki systemowej `libnspr4.so` dla Chromium                  | ✅ 2/2, 1 min 33 s                      |
| Build web, obrazy Dockera  | nie uruchamiano                                                                                     | ✅                                      |

Lokalna porażka E2E to problem środowiska, a nie aplikacji. Przeglądarka nie wystartowała (`exitCode=127`). Naprawa: `sudo bunx playwright install-deps chromium`.

---

## 5. Statystyka znalezionych błędów

### 5.1. Metodologia liczenia

Projekt rozwijano w modelu: zgłoszenie → gałąź → pull request → przegląd kodu → CI → scalenie (squash). Błędy wykryte w trakcie są widoczne jako osobne commity `fix(...)` wewnątrz PR-ów oraz jako czerwone przebiegi CI. Przeanalizowano:

- **63** scalone PR-y i ich **151** commitów; **40** commitów naprawiających błąd (pominięto 1 commit `fix: conflict resolve`, bo to nie defekt);
- **174** przebiegi CI, w tym 7 nieudanych;
- dokument przeglądu bezpieczeństwa `docs/security-review.md` (zadanie ST-25) i 5 zgłoszeń, które z niego wynikły (#95–#99).

Commit typu „Address review findings” często naprawia kilka drobnych rzeczy naraz, ale liczony jest jako jeden błąd. Podane liczby są więc **dolnym oszacowaniem**. Klasyfikację ważności i kategorii przypisano na podstawie treści commitów i opisów PR.

### 5.2. Błędy według ważności

| Ważność   | Liczba | Udział | Przykład                                                                              |
| --------- | -----: | -----: | ------------------------------------------------------------------------------------- |
| Krytyczny |      1 |  2,3 % | hasło Redisa zacommitowane w `docker-compose.yml` i `.env.example`                    |
| Wysoki    |     14 | 31,8 % | open redirect w parametrze powrotu po logowaniu; klucz stego jawnym tekstem w Redisie |
| Średni    |     23 | 52,3 % | wygasły presigned URL miniatury dawał zepsuty obraz; brak limitu kroku DWT            |
| Niski     |      6 | 13,6 % | zakryte („redacted”) słowa nieczytelne na ekranach dotykowych; konwencje nazw         |
| **Razem** | **44** |  100 % |                                                                                       |

```
Krytyczny │█                                1
Wysoki    │██████████████                  14
Średni    │███████████████████████         23
Niski     │██████                           6
```

### 5.3. Błędy według kategorii

| Kategoria                               | Liczba | Udział |
| --------------------------------------- | -----: | -----: |
| Bezpieczeństwo                          |     18 | 40,9 % |
| Poprawność funkcjonalna (w tym dane DB) |      8 | 18,2 % |
| Niezawodność i współbieżność            |      6 | 13,6 % |
| Infrastruktura, build, CI               |      5 | 11,4 % |
| Walidacja danych wejściowych            |      3 |  6,8 % |
| Konwencje procesu (gałąź, tytuł PR)     |      2 |  4,5 % |
| Bezpieczeństwo pamięci (kod C)          |      1 |  2,3 % |
| UI i dostępność                         |      1 |  2,3 % |
| **Razem**                               | **44** |  100 % |

```
Bezpieczeństwo      │██████████████████  18
Funkcjonalne        │████████             8
Niezawodność        │██████               6
Infrastruktura/CI   │█████                5
Walidacja wejścia   │███                  3
Konwencje           │██                   2
Pamięć (C)          │█                    1
UI / a11y           │█                    1
```

### 5.4. Błędy według modułu

| Moduł                                         | Liczba | Udział | Testy modułu | Błędy na 100 testów |
| --------------------------------------------- | -----: | -----: | -----------: | ------------------: |
| API (`apps/api`)                              |     14 | 31,8 % |          548 |                 2,6 |
| Frontend (`apps/web`)                         |     11 | 25,0 % |          179 |                 6,1 |
| Silnik (`stego-engine`, `image-io`, `native`) |      9 | 20,5 % |         1174 |                 0,8 |
| Infrastruktura / CI / skrypty                 |      6 | 13,6 % |           24 |                   — |
| Worker (`apps/worker`)                        |      3 |  6,8 % |          115 |                 2,6 |
| Baza danych (`packages/db`)                   |      1 |  2,3 % |          137 |                 0,7 |

Frontend ma najwięcej błędów na 100 testów (6,1) i jednocześnie najsłabsze pokrycie. Silnik ma najwięcej testów i najmniej błędów na test (0,8).

### 5.5. Błędy według sposobu wykrycia

| Sposób wykrycia                                     | Liczba | Udział |
| --------------------------------------------------- | -----: | -----: |
| Przegląd kodu w pull requeście                      |     24 | 54,5 % |
| Testy automatyczne (unit, integracyjne, sanitizery) |     10 | 22,7 % |
| Przegląd bezpieczeństwa i testy ataków (ST-25)      |      6 | 13,6 % |
| CI (pipeline na GitHub Actions)                     |      4 |  9,1 % |
| **Razem**                                           | **44** |  100 % |

Wszystkie 44 błędy znaleziono **przed wdrożeniem**, zanim zmiana trafiła na `main` albo w ramach zaplanowanego przeglądu. Żaden błąd nie został zgłoszony z produkcji (w repozytorium nie ma zgłoszeń z etykietą `type:bug`).

### 5.6. Rejestr błędów

| ID   | PR   | Moduł    | Opis                                                                                      | Kategoria      | Ważność   | Wykrycie          | Status                       |
| ---- | ---- | -------- | ----------------------------------------------------------------------------------------- | -------------- | --------- | ----------------- | ---------------------------- |
| B-01 | #43  | infra    | Hasło Redisa zacommitowane w repozytorium; porty usług otwarte poza localhost             | Bezpieczeństwo | Krytyczny | Przegląd kodu     | Naprawiony (hasło zmienione) |
| B-02 | #45  | worker   | Błąd bazy po udanym zadaniu liczony jako nieudana próba (ponowne wykonanie)               | Niezawodność   | Wysoki    | Testy             | Naprawiony                   |
| B-03 | #45  | worker   | Pętla mogła wystartować drugi raz; nakładające się odnowienia dzierżawy                   | Współbieżność  | Średni    | Testy             | Naprawiony                   |
| B-04 | #46  | engine   | Odczytana wiadomość wyciekała w wynikach metryk                                           | Bezpieczeństwo | Średni    | Przegląd kodu     | Naprawiony                   |
| B-05 | #46  | engine   | Brak limitu 64 KiB na wiadomość; jej długość w treści błędu                               | Bezpieczeństwo | Średni    | Przegląd kodu     | Naprawiony                   |
| B-06 | #60  | api      | Brak walidacji kluczy obiektów S3 i limitu TTL presigned URL                              | Bezpieczeństwo | Średni    | Przegląd kodu     | Naprawiony                   |
| B-07 | #62  | image-io | Uszkodzona struktura PNG nie dawała `InvalidImageError`                                   | Walidacja      | Wysoki    | Testy             | Naprawiony                   |
| B-08 | #63  | api      | Słabości auth wskazane w przeglądzie bezpieczeństwa                                       | Bezpieczeństwo | Wysoki    | Przegląd bezp.    | Naprawiony                   |
| B-09 | #66  | engine   | Dekoder ECC akceptował za krótkie słowa kodowe                                            | Walidacja      | Średni    | Testy             | Naprawiony                   |
| B-10 | #67  | native   | Jądro DCT przyjmowało nakładające się bufory (UB w C)                                     | Pamięć (C)     | Wysoki    | Testy, sanitizery | Naprawiony                   |
| B-11 | #68  | engine   | Cele współczynników LL poza zakresem dla nasyconych obrazów                               | Funkcjonalny   | Średni    | Testy             | Naprawiony                   |
| B-12 | #68  | engine   | Krok kwantyzacji DWT bez górnego limitu (255)                                             | Funkcjonalny   | Średni    | Testy             | Naprawiony                   |
| B-13 | #72  | worker   | Publikacja wake-up bez limitu czasu; niestabilny test ponownego połączenia                | Niezawodność   | Średni    | Testy             | Naprawiony                   |
| B-14 | #74  | api      | Ponawianie kodowania, rozmiar wiadomości i logowanie wymagały utwardzenia                 | Niezawodność   | Średni    | Przegląd kodu     | Naprawiony                   |
| B-15 | #77  | web      | Open redirect przez `..` i zakodowany ukośnik w parametrze powrotu                        | Bezpieczeństwo | Wysoki    | Testy             | Naprawiony                   |
| B-16 | #77  | web      | Cache nie był czyszczony po zmianie sesji (dane poprzedniego użytkownika)                 | Bezpieczeństwo | Średni    | Przegląd kodu     | Naprawiony                   |
| B-17 | #85  | web      | Wygasłe miniatury, nieodświeżana historia po usunięciu, brak walidacji UUID, fokus        | Funkcjonalny   | Średni    | Przegląd kodu     | Naprawiony                   |
| B-18 | #86  | db       | Uwagi z przeglądu schematu kluczy użytkownika                                             | Funkcjonalny   | Średni    | Przegląd kodu     | Naprawiony                   |
| B-19 | #87  | api      | Parsowanie klucza i repozytorium w pamięci przepuszczały błędne dane                      | Walidacja      | Średni    | Przegląd kodu     | Naprawiony                   |
| B-20 | #88  | engine   | Osadzanie z kluczem wychodziło poza regiony ładunku                                       | Funkcjonalny   | Wysoki    | Testy             | Naprawiony                   |
| B-21 | #91  | web      | Klucz stego trafiał do cache TanStack Query                                               | Bezpieczeństwo | Wysoki    | Przegląd kodu     | Naprawiony                   |
| B-22 | #92  | web      | Uwagi z przeglądu widoku laboratorium (runda 1)                                           | Funkcjonalny   | Średni    | Przegląd kodu     | Naprawiony                   |
| B-23 | #92  | web      | Uwagi z przeglądu widoku laboratorium (runda 2)                                           | Funkcjonalny   | Średni    | Przegląd kodu     | Naprawiony                   |
| B-24 | #93  | web/e2e  | Uwagi z przeglądu testu E2E                                                               | Infrastruktura | Niski     | Przegląd kodu     | Naprawiony                   |
| B-25 | #94  | api/web  | Brak nagłówków `nosniff`, `X-Frame-Options`, `Referrer-Policy`; presigned URL cache'owane | Bezpieczeństwo | Wysoki    | Przegląd bezp.    | Naprawiony                   |
| B-26 | #100 | infra    | Uwagi z przeglądu pipeline'u wdrożenia                                                    | Infrastruktura | Średni    | Przegląd kodu     | Naprawiony                   |
| B-27 | #102 | api      | Ponowne użycie refresh tokenu nie unieważniało wydanych access tokenów (do 15 min)        | Bezpieczeństwo | Wysoki    | Przegląd bezp.    | Naprawiony                   |
| B-28 | #102 | api      | Uwagi z przeglądu poprawki B-27                                                           | Bezpieczeństwo | Średni    | Przegląd kodu     | Naprawiony                   |
| B-29 | #103 | api      | Limit prób logowania na konto nie działał przy równoległym ataku z wielu IP               | Bezpieczeństwo | Wysoki    | Przegląd bezp.    | Naprawiony                   |
| B-30 | #103 | api      | Udane logowanie właściciela zerowało licznik atakującego                                  | Bezpieczeństwo | Wysoki    | Przegląd kodu     | Naprawiony                   |
| B-31 | #104 | api      | Brak logowania degradacji przy niedostępnym Redisie                                       | Niezawodność   | Niski     | Przegląd kodu     | Naprawiony                   |
| B-32 | #105 | api      | Klucz stego i wiadomości jawnym tekstem w Redisie                                         | Bezpieczeństwo | Wysoki    | Przegląd bezp.    | Naprawiony (AES-256-GCM)     |
| B-33 | #105 | api      | Uwagi z przeglądu poprawki B-32                                                           | Bezpieczeństwo | Średni    | Przegląd kodu     | Naprawiony                   |
| B-34 | #106 | web      | CSP z `'unsafe-inline'`; brak nonce                                                       | Bezpieczeństwo | Wysoki    | Przegląd bezp.    | Naprawiony                   |
| B-35 | #106 | web      | Uwagi z przeglądu poprawki CSP                                                            | Bezpieczeństwo | Średni    | Przegląd kodu     | Naprawiony                   |
| B-36 | #107 | infra    | Uwagi z przeglądu utwardzania kontenerów                                                  | Infrastruktura | Średni    | Przegląd kodu     | Naprawiony                   |
| B-37 | #115 | api      | Koperta klucza nie była sprawdzana po otwarciu; klucz nie był czyszczony z pamięci        | Bezpieczeństwo | Wysoki    | Przegląd kodu     | Naprawiony                   |
| B-38 | #115 | api      | Repozytorium w pamięci rozstrzygało remisy inaczej niż Postgres                           | Funkcjonalny   | Średni    | Przegląd kodu     | Naprawiony                   |
| B-39 | #118 | web      | Zakryte słowa nieczytelne na dotyku, w druku i w trybie wysokiego kontrastu               | UI / a11y      | Niski     | Przegląd kodu     | Naprawiony                   |
| B-40 | #32  | scripts  | Publikacja wiki wymagała utwardzenia                                                      | Infrastruktura | Niski     | Przegląd kodu     | Naprawiony                   |
| B-41 | #69  | engine   | Test SSIM na obrazie 4096² przekraczał limit czasu na runnerze CI (3 czerwone przebiegi)  | Niezawodność   | Średni    | CI                | Naprawiony (timeout 60 s)    |
| B-42 | #49  | web      | `bun.lock` niezgodny z `package.json` (`--frozen-lockfile` nie przechodził)               | Infrastruktura | Średni    | CI                | Naprawiony                   |
| B-43 | —    | proces   | Tytuł PR od Dependabota niezgodny z konwencją (2 przebiegi)                               | Konwencje      | Niski     | CI                | Naprawiony                   |
| B-44 | #40  | proces   | Nazwa gałęzi Dependabota niezgodna z konwencją                                            | Konwencje      | Niski     | CI                | Naprawiony                   |

### 5.7. Stabilność CI

| Wynik przebiegu | Liczba | Udział |
| --------------- | -----: | -----: |
| Sukces          |    158 | 90,8 % |
| Porażka         |      7 |  4,0 % |
| Anulowany       |      9 |  5,2 % |

Anulowane przebiegi to te zastąpione nowszym pushem do tej samej gałęzi (`cancel-in-progress`). Wszystkie 7 porażek wyjaśniono (B-41 do B-44). Ostatnie przebiegi na `main` są zielone we wszystkich 8 zadaniach.

---

## 6. Uwagi z bieżącego przebiegu (nowe, nienaprawione)

Żadna z uwag nie wpływa na działanie aplikacji. To drobne sprawy jakościowe wykryte przez Biome i przy uruchamianiu testów:

| ID   | Plik / miejsce                                         | Opis                                                                                  | Ważność    |
| ---- | ------------------------------------------------------ | ------------------------------------------------------------------------------------- | ---------- |
| N-01 | `apps/worker/src/operations/operations.db.test.ts:210` | nieużywana zmienna `ann` w teście                                                     | Niski      |
| N-02 | `apps/web/src/hooks/use-confirm-focus.ts:15`           | komentarz `biome-ignore`, który niczego nie wycisza                                   | Niski      |
| N-03 | `biome.json:2`                                         | `$schema` wskazuje 2.6.4, a w projekcie jest Biome 2.6.10                             | Informacja |
| N-04 | lokalne `node_modules`                                 | zainstalowany Biome 2.6.9, w `package.json` jest 2.6.10; wystarczy `bun install`      | Informacja |
| N-05 | `PYTANIA-FRONTEND.md` (nieśledzony)                    | niesformatowany; zablokuje `biome ci`, jeśli trafi do commita bez `bun run check:fix` | Niski      |

Dwa ostrzeżenia `noConsole` w testach są celowe: testy podmieniają `console`, żeby sprawdzić, że żaden log nie zawiera sekretu.

---

## 7. Ryzyka zaakceptowane świadomie

Te zachowania nie są błędami. Zespół zdecydował o nich w ADR-ach i opisał je w `docs/security-review.md`:

- **Redis fail-open (ADR 0003):** gdy Redis nie działa, limity zapytań i denylista tokenów nie działają. Wylogowany token żyje wtedy do 15 minut, a każda taka degradacja jest logowana.
- **Blokada konta przez atakującego:** kto zna e-mail, może zablokować logowanie z nieznanych IP na okno 15 minut. Znane urządzenia właściciela są z tego wyłączone.
- **Klucze odzyskiwalne przez serwer (ADR 12):** zrzut bazy razem z `KEY_ENCRYPTION_KEY` ujawnia klucze. Nie ma jeszcze narzędzia do rotacji KEK.
- **Bomba dekompresyjna na granicy limitu:** obraz 4096² dekoduje się do 64 MiB. Ograniczają to 2 sloty dekodowania na proces i limity pamięci kontenera.

---

## 8. Wnioski i rekomendacje

1. **Jakość jest wysoka i mierzalna.** 0 niezaliczonych testów spośród 2319, ok. 96 % pokrycia, czyste sanitizery C i zielone E2E w CI. Każda zmiana przechodzi 8 automatycznych bramek, zanim trafi na `main`.
2. **Przegląd kodu znalazł najwięcej błędów (54,5 %),** ale bez testów automatycznych nie dałoby się bezpiecznie wprowadzać jego poprawek. Każda poprawka bezpieczeństwa (B-27, B-29, B-32) ma test, który ją utrwala, a w PR #102 zrobiono ręczny test mutacyjny.
3. **Przegląd bezpieczeństwa był najbardziej opłacalny.** 6 zaplanowanych ustaleń to 6 błędów o wysokiej ważności i dedykowany zestaw testów ataków, który teraz chroni przed regresją.
4. **Najsłabszym punktem jest frontend:** 6,1 błędu na 100 testów, hooki Reacta pokryte w 22–52 %, a 63 komponenty `.tsx` bez testów jednostkowych. Rekomendacja: dodać testy komponentów (np. React Testing Library w trybie `happy-dom`) przynajmniej dla `use-operation`, `use-session` i formularzy kodowania/dekodowania.
5. **Drobne porządki:** usunąć N-01 i N-02, zaktualizować `$schema` w `biome.json` (N-03), uruchomić `bun install` (N-04) i doinstalować zależności Playwrighta w WSL, żeby E2E działało także lokalnie.

---

## Załącznik A. Jak odtworzyć wyniki

```bash
bun install
bun run infra:up && bun run db:migrate

# testy jednostkowe i integracyjne z pokryciem (jak w CI)
TEST_DATABASE_URL=postgres://stego:<hasło>@localhost:5432/stego_test \
TEST_REDIS_URL=redis://:<hasło>@localhost:6379/1 \
TEST_S3_ENDPOINT=http://localhost:9000 TEST_S3_BUCKET=stego-test \
TEST_S3_ACCESS_KEY_ID=<klucz> TEST_S3_SECRET_ACCESS_KEY=<sekret> \
bun test --coverage

bun run typecheck          # TypeScript
bunx biome ci .            # lint + format
bun run native:sanitize    # jądra C pod ASan + UBSan
bun run e2e                # Playwright (wymaga: bunx playwright install --with-deps chromium)
```

Bez zmiennych `TEST_*` testy wymagające Postgresa, Redisa lub S3 są pomijane, a reszta działa na fake'ach w pamięci.

## Załącznik B. Źródła danych do statystyk

- wynik `bun test --coverage` i raport JUnit z 10.12.2026;
- historia 63 scalonych PR-ów (151 commitów) i 174 przebiegów workflow CI (`gh pr list`, `gh run list`);
- `docs/security-review.md`, zgłoszenia #95–#99;
- lista zgłoszeń GitHub (52 zgłoszenia, wszystkie zamknięte, 0 z etykietą `type:bug`).

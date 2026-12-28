# Testy komponentów frontendu

**Przedmiot testów:** `apps/web`, czyli formularze, strażnik tras, klucze i hooki Reacta.
**Wersja:** commit `b8151ef` (gałąź `main`) z dodanymi testami, stan na 28.12.2026.
**Narzędzia:** `bun:test` 1.4.4, React Testing Library 16.3.3, user-event 14.6.15, happy-dom 21.0.4.

## 1. Cel

Raport z 10.12.2026 wskazał frontend jako najsłabiej przetestowaną warstwę: hooki Reacta miały 22–52 % pokrycia linii, a komponentów `.tsx` nie ładował żaden test jednostkowy. Ten zestaw realizuje rekomendację nr 4 z tamtego raportu.

## 2. Metoda

- **Test z perspektywy użytkownika.** Test szuka pól i przycisków po etykiecie lub roli, wpisuje tekst, klika i sprawdza to, co widać na ekranie, oraz to, co zostało wysłane do API.
- **Prawdziwy kod aplikacji.** Działają prawdziwe komponenty, klient API, walidacja Zod, TanStack Query i dostawcy kontekstu. Zastąpione są tylko `fetch` i router Next.js.
- **Brak cichych zapytań.** Zapytanie do endpointu, którego test nie zadeklarował, dostaje odpowiedź 501.
- **Izolacja.** `bun test` uruchamia wszystkie pliki w jednym procesie, dlatego DOM jest instalowany na czas pliku i potem usuwany. Testy API i workera nie widzą globali przeglądarki.

## 3. Wyniki

| Wskaźnik                             |         Przed |            Po |
| ------------------------------------ | ------------: | ------------: |
| Testy w całym projekcie              |          2334 |      **2394** |
| Zaliczone / niezaliczone / pominięte | 2306 / 0 / 28 | 2366 / 0 / 28 |
| Pliki testowe                        |           103 |           112 |
| Asercje                              |       143 010 |       143 145 |
| Pliki objęte pomiarem pokrycia       |           163 |           197 |
| Pokrycie linii (średnia z plików)    |       95,65 % |       95,94 % |
| Pokrycie funkcji (średnia z plików)  |       95,58 % |       95,14 % |

Obie kolumny zmierzono na tym samym commicie, z PostgreSQL, Redis i S3. Pokrycie funkcji spadło o 0,44 p.p., ponieważ pomiar objął 34 nowe pliki, w tym komponenty wcześniej pomijane.

### Pokrycie linii w plikach objętych testami

| Plik                                 |   Przed |          Po |
| ------------------------------------ | ------: | ----------: |
| `hooks/use-operation.ts`             | 29,41 % |   **100 %** |
| `hooks/use-cooldown.ts`              | 21,74 % |   **100 %** |
| `hooks/use-session.ts`               | 42,86 % |   **100 %** |
| `lib/key-api.ts`                     | 62,50 % |   **100 %** |
| `lib/api.ts`                         | 87,12 % | **94,70 %** |
| `components/auth/auth-form.tsx`      |    brak |   **100 %** |
| `components/auth/require-auth.tsx`   |    brak |   **100 %** |
| `components/keys/key-reveal.tsx`     |    brak |   **100 %** |
| `components/keys/key-provider.tsx`   |    brak |   **100 %** |
| `components/stego/decode-view.tsx`   |    brak | **96,89 %** |
| `components/stego/method-fields.tsx` |    brak | **96,62 %** |
| `components/stego/image-picker.tsx`  |    brak | **93,89 %** |
| `components/stego/encode-view.tsx`   |    brak | **60,37 %** |

## 4. Przypadki testowe

Identyfikator jest częścią nazwy testu, więc przypadek można uruchomić osobno, np. `bun test apps/web -t FE-25`. 46 przypadków daje 60 wykonań, bo część jest parametryczna.

| ID    | Przypadek                                         | Oczekiwany wynik                                             | Technika             | Wynik |
| ----- | ------------------------------------------------- | ------------------------------------------------------------ | -------------------- | :---: |
| FE-01 | Poprawne logowanie                                | powrót na stronę, z której przyszedł użytkownik              | scenariusz główny    |  ✅   |
| FE-02 | Parametr powrotu `//evil.example`                 | przekierowanie na `/`                                        | bezpieczeństwo       |  ✅   |
| FE-03 | Niepoprawny e-mail                                | pole oznaczone i z fokusem, brak zapytania                   | test negatywny       |  ✅   |
| FE-04 | Odrzucone dane logowania                          | komunikat nie zdradza, co było błędne                        | bezpieczeństwo       |  ✅   |
| FE-05 | Odpowiedź 429 z `Retry-After`                     | odliczanie, drugie kliknięcie nic nie wysyła                 | przejścia stanów     |  ✅   |
| FE-06 | Dobre hasło, odrzucony klucz stego                | użytkownik zalogowany, może kontynuować bez klucza           | przejścia stanów     |  ✅   |
| FE-07 | Klucz stego w złym formacie                       | błąd przed wysłaniem                                         | test negatywny       |  ✅   |
| FE-08 | Podgląd hasła                                     | hasło ukryte do czasu kliknięcia                             | przejścia stanów     |  ✅   |
| FE-09 | Rejestracja                                       | najpierw rejestracja, potem logowanie                        | scenariusz główny    |  ✅   |
| FE-10 | Hasło o długości 7 / 8 / 128 / 129                | odrzucone / przyjęte / przyjęte / odrzucone                  | wartości brzegowe    |  ✅   |
| FE-11 | Wejście zalogowanego na chronioną stronę          | treść widoczna dopiero po sprawdzeniu sesji                  | scenariusz główny    |  ✅   |
| FE-12 | Wejście gościa na chronioną stronę                | logowanie z zapamiętaną ścieżką powrotu                      | bezpieczeństwo       |  ✅   |
| FE-13 | Błąd 500 przy sprawdzaniu sesji                   | brak wylogowania, można ponowić                              | wstrzykiwanie awarii |  ✅   |
| FE-14 | Pełne dekodowanie                                 | postęp zadania, potem odczytana wiadomość                    | scenariusz główny    |  ✅   |
| FE-15 | Dekodowanie bez obrazu                            | przycisk nieaktywny                                          | test negatywny       |  ✅   |
| FE-16 | Ręczny wybór metody i parametrów                  | parametry i ECC trafiają do zapytania                        | klasy równoważności  |  ✅   |
| FE-17 | Przepis błędny, potem poprawny ze spacjami        | blokada, potem wysłanie bez spacji                           | klasy równoważności  |  ✅   |
| FE-18 | Unieważniony przepis                              | wyjaśnienie przy polu                                        | test negatywny       |  ✅   |
| FE-19 | Limit zapytań przy dekodowaniu                    | odliczanie i ponowne odblokowanie                            | przejścia stanów     |  ✅   |
| FE-20 | Wynik: brak wiadomości / uszkodzona / inna metoda | właściwa etykieta, brak wiadomości                           | klasy równoważności  |  ✅   |
| FE-21 | Dwie znalezione warstwy                           | obie wiadomości widoczne                                     | scenariusz główny    |  ✅   |
| FE-22 | Wiadomość zawierająca kod HTML                    | pokazana jako tekst (ochrona przed XSS)                      | bezpieczeństwo       |  ✅   |
| FE-23 | Zadanie kończy się błędem                         | podany powód, koniec odpytywania                             | przejścia stanów     |  ✅   |
| FE-24 | Ukrycie wiadomości                                | poprawne zapytanie, przejście do operacji                    | scenariusz główny    |  ✅   |
| FE-25 | Wiadomość równa pojemności i o 1 bajt dłuższa     | przyjęta / odrzucona                                         | wartości brzegowe    |  ✅   |
| FE-26 | Polskie znaki i emoji                             | liczone bajty UTF-8, nie znaki                               | klasy równoważności  |  ✅   |
| FE-27 | Kodowanie warstwowe                               | maks. 3 warstwy, za mała pojemność jednej blokuje formularz  | wartości brzegowe    |  ✅   |
| FE-28 | Kodowanie z kluczem konta i bez niego             | `keyed` zgodne z wyborem                                     | klasy równoważności  |  ✅   |
| FE-29 | Brak klucza konta                                 | opcja nieaktywna, link do strony klucza                      | test negatywny       |  ✅   |
| FE-30 | API odrzuca za długą wiadomość                    | komunikat z rozmiarami, pole oznaczone                       | test negatywny       |  ✅   |
| FE-31 | Wgranie pliku                                     | plik wysłany, zapisany obraz wybrany                         | scenariusz główny    |  ✅   |
| FE-32 | Plik 10 MiB i o 1 bajt większy                    | wysłany / zatrzymany w przeglądarce                          | wartości brzegowe    |  ✅   |
| FE-33 | API odrzuca plik                                  | powód widoczny, nic nie wybrano                              | test negatywny       |  ✅   |
| FE-34 | Wybór zapisanego obrazu                           | właściwy obraz przekazany do formularza                      | scenariusz główny    |  ✅   |
| FE-35 | Parametry LSB, DCT i DWT na granicach zakresu     | błąd tylko poza zakresem (9 zestawów danych)                 | wartości brzegowe    |  ✅   |
| FE-36 | Puste pole liczbowe                               | błąd, a nie zero                                             | test negatywny       |  ✅   |
| FE-37 | Zmiana metody                                     | parametry domyślne, ECC zachowane                            | przejścia stanów     |  ✅   |
| FE-38 | Zamknięcie okna z nowym kluczem                   | możliwe dopiero po potwierdzeniu zapisu                      | przejścia stanów     |  ✅   |
| FE-39 | Kopiowanie klucza                                 | cały klucz w schowku                                         | scenariusz główny    |  ✅   |
| FE-40 | Zablokowany schowek                               | klucz zaznaczony do ręcznego skopiowania                     | wstrzykiwanie awarii |  ✅   |
| FE-41 | Zamknięcie karty z widocznym kluczem              | ostrzeżenie, tylko gdy klucz jest na ekranie                 | przejścia stanów     |  ✅   |
| FE-42 | Wylogowanie z zapamiętanym kluczem                | klucz usunięty; nigdy w `localStorage`, sesji ani ciasteczku | bezpieczeństwo       |  ✅   |
| FE-43 | Wydanie, rotacja, unieważnienie klucza            | właściwe metody i adresy                                     | scenariusz główny    |  ✅   |
| FE-44 | Brak klucza (404) i awaria (500)                  | `null` / błąd                                                | klasy równoważności  |  ✅   |
| FE-45 | Weryfikacja unieważnionego klucza                 | wynik z kodem błędu, bez wyjątku                             | test negatywny       |  ✅   |
| FE-46 | Odpowiedź API niezgodna z kontraktem              | odrzucona przez walidację                                    | wstrzykiwanie awarii |  ✅   |

## 5. Test mutacyjny

Aby sprawdzić, czy testy naprawdę wykrywają błędy, do kodu wprowadzono ręcznie 12 usterek, po jednej naraz. **Wykryto 12 z 12.** Usterki dobrano ręcznie, więc wynik nie jest pełnym wskaźnikiem mutacji całego frontendu.

| Wprowadzona usterka                            | Wykryta przez |
| ---------------------------------------------- | ------------- |
| Brak kontroli adresu powrotu (open redirect)   | FE-02         |
| Formularz logowania ignoruje limit zapytań     | FE-05         |
| Strażnik tras gubi ścieżkę powrotu             | FE-12         |
| Odpytywanie zadania nigdy się nie kończy       | FE-23         |
| Brak odpytywania zadania                       | FE-14, FE-23  |
| Przepis nie jest wysyłany do API               | FE-17         |
| Pojemność porównywana przez `<` zamiast `<=`   | FE-25         |
| Kodowanie zawsze żąda klucza                   | FE-24, FE-28  |
| Limit pliku porównywany przez `>=` zamiast `>` | FE-32         |
| Okno klucza można zamknąć bez potwierdzenia    | FE-38         |
| Klucz pozostaje w pamięci po wylogowaniu       | FE-42         |
| Zmiana metody gubi korekcję błędów             | FE-37         |

## 6. Wnioski i ograniczenia

1. Testy nie wykryły nowych błędów w aplikacji.
2. Najważniejsze ścieżki użytkownika (logowanie, kodowanie, dekodowanie, klucze) mają teraz testy, które działają bez przeglądarki i backendu. Testy całego `apps/web` trwają ok. 7 s.
3. Nadal bez testów komponentów są: laboratorium, historia, galeria oraz zarządzanie kluczami (`key-manager`). Częściowo pokryte są widok wyniku kodowania (`encode-view`, 60 %) i ponowna weryfikacja klucza (`key-retry-card`, 69 %).
4. happy-dom nie rysuje strony, więc układ, style i CSP nadal sprawdza tylko E2E w Playwright. Testów E2E w tym przebiegu nie uruchamiano.

## 7. Jak odtworzyć

```bash
bun install
bun test apps/web              # testy frontendu
bun test apps/web -t FE-25     # jeden przypadek
bun test apps/web --coverage   # z pokryciem
```

Liczby dla całego projektu wymagają zmiennych `TEST_*` opisanych w załączniku A głównego raportu.

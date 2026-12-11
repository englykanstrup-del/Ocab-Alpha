# Sikkerhed i Ocab Alpha

Status 11. december 2026. Systemet er gjort klar til Railway, men er **ikke online**.

## Kort fortalt

Ingen kan se noget i systemet uden at logge ind med tre ting: e-mail, adgangskode og en 6-cifret kode fra en godkender-app på din telefon. Der findes ingen side, hvor man selv kan oprette en bruger. Alt andet end login-siden svarer "Findes ikke" eller sender videre til login.

## Det er gjort

| Trussel | Beskyttelse |
|---|---|
| Nogen gætter din adgangskode | Kræver også en engangskode fra godkender-appen (tofaktor). Adgangskoden skal være mindst 14 tegn. |
| Mange gæt efter hinanden | Kontoen låses i 15 minutter efter 5 forkerte forsøg. Højst 10 loginforsøg pr. 15 minutter fra samme adresse. |
| Nogen ser en engangskode over skulderen | Samme engangskode virker kun én gang. |
| Databasen bliver stjålet | Adgangskoder gemmes kun som scrypt-hash med salt. Sessioner gemmes kun som hash, så en stjålen database ikke giver adgang. |
| Glemt at logge ud | Du logges ud efter 8 timer uden brug og senest efter 7 dage. "Log ud" lukker sessionen på serveren. |
| Falske formularer på andre hjemmesider (CSRF) | Cookien er `SameSite=Strict`, og serveren afviser ændringer, der ikke kommer fra vores egne sider. |
| Ondsindet kode i siden (XSS) | Streng Content-Security-Policy: kun vores eget script med en ny nonce pr. side, ingen eksterne scripts. Tekst fra brugere escapes. |
| Siden vises i en ramme på en anden side | Forbudt (`frame-ancestors 'none'`, `X-Frame-Options: DENY`). |
| Aflytning | Kun https (HSTS i et år). Cookien er `Secure`, `HttpOnly` og `__Host-`. |
| Søgemaskiner finder siden | `robots.txt` og `X-Robots-Tag: noindex`. |
| Data sendes til andre | Skrifttyper og ikoner ligger på vores egen server. Ingen Google Fonts, ingen sporing. |
| Fejlbeskeder afslører noget | Brugeren ser kun "Der skete en fejl". Detaljer kun i serverens log. |
| Opsætningssiden misbruges | Virker kun med en lang engangskode fra Railway og kun indtil første bruger er oprettet. Derefter er den lukket for altid. |
| Kendte huller i pakker | `npm audit`: 0 kendte sårbarheder 11-12-2026. |

Alle loginforsøg (ok, forkert, låst, ukendt e-mail) gemmes i tabellen `loginforsoeg` med tid og adresse.

Testene i `server/app.test.ts` tjekker punkterne ovenfor, hver gang koden ændres.

## Skal gøres, før systemet kommer online

1. Vælg region **EU West (Amsterdam)** for både server og database i Railway.
2. Underskriv Railways databehandleraftale (gjort af brugeren 11-12-2026).
3. Sæt `OPSAETNING_KODE` (mindst 20 tilfældige tegn), opret din bruger på `/opsaetning`, og **fjern variablen igen**.
4. Sæt `TRUST_PROXY=1`, så låsning og begrænsning bruger den rigtige IP-adresse.
5. Brug kun Railways egen https-adresse eller et domæne med https.
6. Slå tofaktor til på din GitHub- og Railway-konto. Den, der har adgang til dem, har adgang til systemet.
7. Slå daglig backup af databasen til i Railway.

## Kommer senere

- Billeder: gemmes i Railway Buckets (privat). De vises kun gennem serveren for brugere, der er logget ind, aldrig med et offentligt link.
- Når andre end dig skal bruge systemet: roller (hvem må se hvad), Microsoft 365-login og en vurdering fra IT.
- Overvejes: kun adgang fra bestemte IP-adresser. Det passer dårligt, når du arbejder på telefonen ude på skadestedet, derfor er det ikke slået til.

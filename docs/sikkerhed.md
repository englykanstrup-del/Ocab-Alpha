# Sikkerhed i Ocab Alpha

Status 12. december 2026. Systemet er gjort klar til Railway, men er **ikke online**.

## Kort fortalt

Ingen kan se noget i systemet uden at logge ind i to trin: først e-mail og adgangskode, derefter en 6-cifret kode, som sendes til din mail. Der findes ingen side, hvor man selv kan oprette en bruger. Alt andet end login-siden svarer "Findes ikke" eller sender videre til login.

## Det er gjort

- Billeder: serveren tager kun imod JPEG (tjekkes på filens indhold), højst 8 MB, og kun efter login. Filerne ligger i en privat bucket og hentes gennem serveren.

| Trussel | Beskyttelse |
|---|---|
| Nogen gætter din adgangskode | Kræver også en engangskode på mail (tofaktor). Adgangskoden skal være mindst 14 tegn. Forkert adgangskode sender ingen mail. |
| Mange gæt efter hinanden | Kontoen låses i 15 minutter efter 5 forkerte forsøg. Højst 10 loginforsøg pr. 15 minutter fra samme adresse. |
| Nogen får fat i en kode fra mailen | Koden virker kun én gang, kun i 10 minutter og kun i den browser, hvor adgangskoden blev tastet. Efter 5 forkerte gæt er koden brugt op. |
| Nogen fylder din mail med koder | Højst 5 koder pr. kvarter, og kun efter rigtig adgangskode. |
| Mailen kan ikke sendes | Så kommer ingen ind. Der er ingen bagdør. |
| Databasen bliver stjålet | Adgangskoder gemmes kun som scrypt-hash med salt. Koder og sessioner gemmes kun som hash, så en stjålen database ikke giver adgang. |
| Glemt at logge ud | Du logges ud efter 8 timer uden brug og senest efter 7 dage. "Log ud" lukker sessionen på serveren. |
| Falske formularer på andre hjemmesider (CSRF) | Cookien er `SameSite=Strict`, og serveren afviser ændringer, der ikke kommer fra vores egne sider. |
| Ondsindet kode i siden (XSS) | Streng Content-Security-Policy: kun vores eget script med en ny nonce pr. side, ingen eksterne scripts. Tekst fra brugere escapes. |
| Siden vises i en ramme på en anden side | Forbudt (`frame-ancestors 'none'`, `X-Frame-Options: DENY`). |
| Aflytning | Kun https (HSTS i et år). Cookien er `Secure`, `HttpOnly` og `__Host-`. |
| Søgemaskiner finder siden | `robots.txt` og `X-Robots-Tag: noindex`. |
| Data sendes til andre | Skrifttyper og ikoner ligger på vores egen server. Ingen Google Fonts, ingen sporing. Mailtjenesten (Resend) får kun din mailadresse og koden. |
| Fejlbeskeder afslører noget | Brugeren ser kun "Der skete en fejl". Detaljer kun i serverens log. |
| Opsætningssiden misbruges | Virker kun med en lang engangskode fra Railway og kun indtil første bruger er oprettet. Derefter er den lukket for altid. |
| Kendte huller i pakker | `npm audit`: 0 kendte sårbarheder 11-12-2026. |

Alle loginforsøg (kode sendt, ok, forkert, forkert kode, låst, ukendt e-mail) gemmes i tabellen `loginforsoeg` med tid og adresse.

Testene i `server/app.test.ts` tjekker punkterne ovenfor, hver gang koden ændres.

## Skal gøres, før systemet kommer online

1. Vælg region **EU West (Amsterdam)** for både server og database i Railway.
2. Underskriv Railways databehandleraftale (gjort af brugeren 11-12-2026).
3. Opret en konto hos Resend med region EU (Irland), bekræft et afsenderdomæne, og sæt `RESEND_API_KEY` og `MAIL_FRA` (fx `Ocab Alpha <login@ditdomæne.dk>`). Railway blokerer almindelig SMTP, derfor bruges Resend.
   *I første omgang uden domæne:* `MAIL_FRA=Ocab Alpha <onboarding@resend.dev>`. Den kan kun sende til den mailadresse, Resend-kontoen er oprettet med, så brugeren i systemet skal have samme adresse. Testafsenderen sender ikke fra EU (kun mailadresse og kode, ingen sagsdata), og mailen kan havne i spam. Skift til eget domæne, før andre skal bruge systemet.
4. Sæt `OPSAETNING_KODE` (mindst 20 tilfældige tegn), opret din bruger på `/opsaetning`, bekræft koden fra mailen, og **fjern variablen igen**.
5. Sæt `TRUST_PROXY=1`, så låsning og begrænsning bruger den rigtige IP-adresse.
6. Brug kun Railways egen https-adresse eller et domæne med https.
7. Slå tofaktor til på din GitHub-, Railway- og mailkonto. Den, der har adgang til din mail, kan modtage dine koder.
8. Slå daglig backup af databasen til i Railway.
9. Opret en **Bucket** i Railway (samme region) til billeder, og giv serveren dens variabler (`BUCKET`, `ENDPOINT`, `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY`, `REGION`). Bucketten er privat; billeder vises kun gennem serveren efter login. Uden bucket gemmes billederne i databasen.

## Kommer senere

- Billeder: gemmes i Railway Buckets (privat). De vises kun gennem serveren for brugere, der er logget ind, aldrig med et offentligt link.
- Når andre end dig skal bruge systemet: roller (hvem må se hvad) og en vurdering fra IT. Microsoft 365 bruges ikke.
- Overvejes: kun adgang fra bestemte IP-adresser. Det passer dårligt, når du arbejder på telefonen ude på skadestedet, derfor er det ikke slået til.

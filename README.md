# Morgen-Briefing – Personal Dashboard

Persönliches Dashboard („Soft Canvas / Lime"-Look, hell + dunkel) mit **echten,
verzögerten Börsenkursen** und interaktivem Chart. Links eine Icon-Leiste zum
Wechseln zwischen Bereichen (Übersicht, Aktien, Watchlist, Kalender, E-Mail,
News, Finanznews, To-Do); noch nicht gebaute Bereiche zeigen eine
Platzhalter-Seite.

**Stack:** React + Vite + TypeScript, Charts mit Recharts. Ein kleiner
Express-Server liefert das Frontend **und** kapselt die Kursquelle
(`/api/stocks`). Läuft als Docker-Container 24/7.

## Datenquellen

| Bereich | Quelle | Status |
| ------- | ------ | ------ |
| **Aktienkurse** (Nordex, iShares Nasdaq 100, iShares MSCI World) | Yahoo Finance über `server/stocks.js` | **echt**, ~15 Min verzögert |
| **Watchlist** – Aktien/ETFs (eigene Auswahl, durchsuchbar) | Finnhub über `server/integrations/finnhub.js` | **echt**, Echtzeit für US-Börsen (USD) |
| **Watchlist** – Krypto | CoinGecko über `server/integrations/coingecko.js`, kein Key nötig | **echt**, 24/7 (EUR) |
| Kalender, Wichtige Mails | iCloud (CalDAV/IMAP) | **echt** |
| **Postfach** – lesen, suchen, senden, Briefing (mit Login) | iCloud IMAP/SMTP über `server/mail/`, Briefing per `claude -p` (Abo) | **echt** |
| News, Finanznews | RSS (Tagesschau, Handelsblatt) | **echt** |
| To-Do | eigene Liste, `data/todos.json` | **echt** |
| **Second Brain** | Obsidian-Vault via Syncthing (`vault/`, nur lesend) | **echt** |

### Postfach und Login

Der Tab **E-Mail** zeigt wichtige Mails mit Vorschau, Posteingang, Gesendet,
Suche (90 Tage), die geöffnete Mail als Klartext und ein Formular zum
Antworten/Senden (mit Bestätigungsschritt, Anhänge nur per Upload, max. 20
Mails/Tag, Protokoll ohne Text in `data/mail-sent.log`). Lesen markiert nichts
als gelesen. Alles davon braucht einen **Login**; die Startseite bleibt offen.

- Login einrichten/erneuern: `node scripts/dashboard-login.mjs [--rotate]`,
  danach `docker compose up -d dashboard`. Passwort liegt in
  `data/DASHBOARD-LOGIN.txt` (chmod 600).
- Briefing „Was muss ich tun?“: täglich ab 06:30 oder per Knopf. Läuft über
  `scripts/mail-briefing-runner.sh`, das der KI-Coach-Runner im selben Cron-Takt
  mit aufruft. Claude bekommt nur Absender, Betreff und Vorschau und kann
  nichts senden.
- Filter (Themen, Domains, Stichwörter): `server/mail-filters.js`.

Feste Watchlist der Sektion „Aktien" anpassen: `WATCHLIST` in
`server/stocks.js`. Späterer Wechsel auf einen bezahlten Echtzeit-Anbieter:
nur `fetchQuotes()` / `fetchHistory()` ersetzen.

Die Watchlist-Sektion pflegst du dagegen im Dashboard selbst (Suchfeld →
„Hinzufügen"); die Auswahl liegt in `data/watchlist.json`. Einrichtung des
Finnhub-Keys: siehe [CONNECT.md](CONNECT.md).

## Projektstruktur

```
client/
  src/
    App.tsx               # Layout: Shell + Sidebar + aktiver Bereich
    nav.tsx               # ← Bereiche der linken Leiste (Registry)
    index.css             # Design-Tokens (hell/dunkel) + Komponenten
    lib/                  # useTheme, useStocks/useHistory, finnhub, time, format
    components/           # Rail (Sidebar), TopBar, PriceChart, SymbolSearch, icons
    modules/
      MarketsSection.tsx    # Kurse (echt) + interaktiver Recharts-Chart
      WatchlistSection.tsx  # Symbolsuche + eigene Watchlist (Finnhub)
      VaultSection.tsx      # Aufgaben + Projekte aus dem Obsidian-Vault
server/
  index.js                # Express: /api/stocks, /api/watchlist, … + Static
  stocks.js               # Yahoo-Client (Session + Cache)
  watchlist-store.js      # Watchlist-Auswahl als JSON (Docker-Volume)
  integrations/
    finnhub.js            # Finnhub-Client: Aktien/ETF-Suche + Kurse (Cache)
    coingecko.js          # CoinGecko-Client: Coin-Suche + Kurse (keylos)
    obsidian.js           # Vault-Parser: Aufgaben, Projekte, Frontmatter
Dockerfile, docker-compose.yml
```

## Entwicklung (lokal)

```bash
npm install
npm run dev          # Frontend :5173 (Backend: npm run dev:server, :3000)
```

## Produktion mit Docker (24/7)

```bash
docker compose up -d --build
```

Erreichbar unter **http://<server-ip>:3000**. `restart: unless-stopped`
startet den Container nach Reboot automatisch neu.

## Design

Weiche neutrale Fläche, darauf ein schwebender Container mit Bento-Karten.
Ein Akzent (Lime) für Daten und Aktiv-Zustände, primäre Aktionen in Ink.
Signature: 45°-schraffierte Datenflächen. Schriften: Outfit (Zahlen/Titel) +
Inter (UI). Tokens siehe `client/src/index.css`.

## Einen neuen Bereich (linke Leiste) hinzufügen

1. Eintrag ins `NAV`-Array in `client/src/nav.tsx` ergänzen
   (`{ id, label, icon }`; Icon aus `components/icons.tsx`).
   → Er erscheint sofort in der Leiste und zeigt eine Platzhalter-Seite.
2. Echten Inhalt bauen: eine Bereichs-Komponente erstellen und in `App.tsx`
   statt der `PlaceholderSection` für diese `id` rendern.

## ETF-Sparplan-Simulation (Tab „Sparplan“)

Simuliert den Trade-Republic-Sparplan mit echten Tagesschlusskursen. Es gibt
**keine** Verbindung zu Trade Republic: keine Zugangsdaten, kein Scraping.
Alle Werte sind vor Steuern.

### Start

```bash
docker compose up -d --build
```

Danach im Dashboard links auf **Sparplan** gehen. Beim ersten Start lädt der Server die
komplette Kurshistorie (dauert ein paar Sekunden), danach einmal täglich um 22:45
Berliner Zeit nach US-Börsenschluss. „Jetzt aktualisieren“ unten auf der Seite
holt die Kurse sofort.

### Config ändern

Alles steht in `config/sparplan.yaml`: Rate, Startdatum, Ausführungstag (1 oder
15), jährliche Erhöhung, Gebühr, ETFs mit Gewichten, Index, Regeln und Schwellen,
Hochrechnungs-Szenarien und Termine. Der Ordner ist nur lesend in den Container
gemountet und wird bei jedem Aufruf neu gelesen: Datei speichern, Seite neu laden,
fertig (kein Neustart nötig). Bei einem Fehler (z. B. Gewichte ≠ 100) zeigt der Tab
die Fehlermeldung an.

Einen weiteren ETF fügst du als neuen Eintrag unter `etfs:` hinzu (die Gewichte
müssen zusammen 100 ergeben). Seine Kurshistorie wird beim nächsten Abruf geladen.

### Nachkauf erfassen

Im Tab unter „Ausführungen und Nachkäufe“ Datum, ETF und Betrag eintragen und auf
**Speichern** tippen. Der Nachkauf zählt zu den Anteilen, zu den Einzahlungen und
zur XIRR und hakt eine offene Nachkauf-Schwelle ab. Löschen über das × in der
Tabelle. Per API geht es auch so:

```bash
curl -X POST -H 'Content-Type: application/json' -d '{"date":"2026-12-03","etfId":"nasdaq100","amount":100}' http://localhost:3000/api/sparplan/buys
```

### Ticker prüfen

```bash
docker compose exec dashboard node server/sparplan/check-tickers.js
```

Das Skript sucht die ISIN bei Yahoo und vergleicht den letzten Yahoo-Schlusskurs
mit dem Xetra-Kurs von onvista als zweiter Quelle (Toleranz 1,5 %). Beide Fonds
haben USD als Fondswährung. Gewählt ist bewusst das Xetra-Listing in EUR. Die
Yahoo-ISIN-Suche liefert nur andere Börsen (z. B. `VWRA.L` in USD an der LSE,
`CSNDX.SW` in der Schweiz), deshalb läuft die Zuordnung über onvista (Symbol +
Kurs). onvista zeigt den Kurs nach Xetra-Schluss (ca. 21–22 Uhr), daher die
kleine Abweichung zum Yahoo-Schlusskurs. Stand 15.11.2026:

| ETF | ISIN | Ticker | Yahoo 13.11. | onvista Xetra |
|---|---|---|---|---|
| iShares Nasdaq 100 (Acc) | IE00B53SZB19 | `SXRV.DE` | 1.446,60 € | 1.456,00 € (Symbol SXRV, 0,65 %) |
| Vanguard FTSE All-World (USD) Acc | IE00BK5BQT80 | `VWCE.DE` | 169,86 € | 170,72 € (Symbol VWCE, 0,49 %) |
| Nasdaq-100 Index | – | `^NDX` | 27.943,74 Pkt. | – |

### Backup der SQLite-Datei

Kurse und Nachkäufe liegen in `data/sparplan.sqlite` (gitignored). Die Kurse
lassen sich jederzeit neu laden. Unersetzlich sind nur die erfassten Nachkäufe.

```bash
docker compose exec dashboard node -e "new (require('node:sqlite').DatabaseSync)('/app/data/sparplan.sqlite').exec(\"VACUUM INTO '/app/data/sparplan-backup.sqlite'\")"
```

Das erzeugt eine konsistente Kopie `data/sparplan-backup.sqlite`, auch während der
Server läuft. Alternativ den Container kurz stoppen und `data/sparplan.sqlite*`
kopieren.

### Tests

```bash
npm test -w server
```

Die Sparplan-Tests (`server/sparplan/sparplan.test.js`) laufen ohne Internet gegen
einen festen Kursdatensatz (`server/sparplan/fixtures/prices.json`). Sie decken ab:
Anteilsberechnung, Wochenend- und Feiertagsverschiebung, jährliche Erhöhung, XIRR
(Excel-Referenz), Rebalancing-Vorschlag, Nachkauf-Schwellen samt Zurücksetzen,
Umstiegsregel und fehlende Kurse.

### Annahmen

- **Stack:** Das Modul ist in das bestehende Dashboard eingebaut (Express +
  React/Recharts), nicht als eigene Python-App. SQLite über das in Node 22
  eingebaute `node:sqlite`. Es braucht keine nativen Pakete und läuft auf jedem
  x86-64-Linux und im Alpine-Container.
- **Kursquelle:** Yahoo Finance (kostenlos, ohne Login, ohne API-Key), Xetra-Listing
  in EUR. Der Index `^NDX` notiert in Punkten (USD), seine komplette Historie ab
  1985 liegt für das Allzeithoch in der Datenbank.
- **Startdatum:** November 2026 (Monat der Einrichtung), Ausführung am 1., also
  am 02.11.2026 (der 1. war ein Sonntag). Wenn dein echter Sparplan früher
  begonnen hat, trag `sparplan.start` ein: alle Ausführungen werden dann
  rückwirkend simuliert.
- **Ausführungskurs** = Xetra-Schlusskurs am Ausführungstag. Trade Republic führt
  tatsächlich über den Tag zu einem anderen Kurs aus, deshalb weicht das echte Depot
  leicht ab.
- **Fehlt ein Kurs**, wird diese Ausführung nicht eingerechnet. Sie steht dann
  als „Kurs fehlt“ in der Tabelle und als Warnung oben. Die Simulation rechnet
  nie still mit einem Ersatzkurs.
- **Handelstage:** Xetra-Kalender (Wochenende, Neujahr, Karfreitag, Ostermontag,
  1. Mai, 24.–26.12., 31.12.). Sonderschließungen können unter `extra_holidays`
  eingetragen werden.
- **Jährliche Erhöhung:** jeweils auf die auf Cent gerundete Vorjahresrate
  (200 → 220 → 242 → 266,20 €). Bei der Aufteilung bekommt der letzte ETF den
  Rest, damit kein Cent verloren geht.
- **XIRR** wird erst ab 90 Tagen Laufzeit normal angezeigt. Davor steht der
  Hinweis „hochgerechnet, wenig aussagekräftig“.
- **Rebalancing:** Der Vorschlag verteilt die aktuelle Monatsrate so, dass die
  Gewichte in `horizon_months` (Standard 6) ohne Kursbewegung wieder beim Soll
  landen. Die Raten sind auf ganze Euro gerundet, Verkäufe gibt es nie.
- **Nachkauf-Schwellen:** Ein Abschwung beginnt am letzten Allzeithoch. Jede
  Schwelle löst darin nur einmal aus, und ein neues Allzeithoch setzt alles
  zurück. Ein Nachkauf ab dem Auslösetag (egal welcher ETF) hakt die älteste
  offene Schwelle ab.
- **Nie-verkaufen-Hinweis:** Gemessen wird die zeitgewichtete Wertentwicklung,
  also der Depotwert ohne die Einzahlungen nach dem Hoch. Sonst würden die
  monatlichen Raten jeden Einbruch verdecken.
- **Umstiegsregel:** Geburtsdatum aus dem Second Brain (06.06.2009), also
  frühestens am 06.06.2034 über das Alter. Der Hinweis verschwindet, sobald die
  Gewichte in der Config den Zielgewichten entsprechen.
- **Hochrechnung:** monatlich verzinst, Startwert ist der aktuelle Depotwert,
  ohne Steuern, Kosten und Inflation.

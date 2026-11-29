// Tests des Strom-Tabs – ohne echte Sensoren. Ausführen: npm test -w server
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { raplDeltaUj, parseProcStat } from './sensors.js'
import { attribute, calibrateRestW, classifyCgroup, intervalEnergy, learnIdlePkgW } from './model.js'
import { resetDbForTests, saveMinute } from './db.js'
import { buildReport } from './report.js'

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`)

test('RAPL-Zähler: normale Differenz und Überlauf', () => {
  assert.equal(raplDeltaUj(1000, 5000, 65532610987), 4000)
  // Überlauf: 200 µJ vor dem Ende + 300 µJ nach dem Neustart bei 0
  assert.equal(raplDeltaUj(65532610787, 300, 65532610987), 500)
  assert.equal(raplDeltaUj(null, 5, 10), null)
})

test('/proc/stat: guest wird nicht doppelt gezählt, iowait zählt als Leerlauf', () => {
  const s = parseProcStat('cpu  100 10 50 800 20 0 5 0 70 0\ncpu0 1 2 3')
  assert.equal(s.busy, 165)
  assert.equal(s.total, 985)
})

test('Energie im Netzbetrieb: Komponenten summieren sich exakt zum Steckdosenwert', () => {
  const e = intervalEnergy({ secs: 60, pkgJ: 4 * 60, displayJ: 0, restW: 3, efficiency: 0.8 })
  assert.equal(e.src, 'modell')
  close(e.dcW, 7)
  close(e.wallW, 8.75)
  close(e.pkgWh + e.restWh + e.displayWh + e.lossWh, e.wallWh)
  close(e.wallWh, (8.75 * 60) / 3600)
})

test('Energie im Akkubetrieb: Akku-Messung ersetzt die Schätzung', () => {
  const e = intervalEnergy({ secs: 60, pkgJ: 3 * 60, measuredJ: 9 * 60, measuredSecs: 60, restW: 3, efficiency: 1 })
  assert.equal(e.src, 'akku')
  close(e.dcW, 9)
  close(e.restWh, (6 * 60) / 3600)
  // unplausibel kleiner Akkuwert: Prozessoranteil wird gedeckelt, Summe bleibt exakt
  const odd = intervalEnergy({ secs: 60, pkgJ: 5 * 60, measuredJ: 4 * 60, measuredSecs: 60, restW: 3, efficiency: 0.85 })
  close(odd.pkgWh + odd.restWh + odd.displayWh + odd.lossWh, odd.wallWh)
  assert.ok(odd.restWh >= 0)
})

test('Aufteilung: Leerlauf = Grundlast, Mehrverbrauch nach CPU-Zeit, Rest an den Kernel', () => {
  // 1 h: Prozessor 5 W, Leerlauf 2 W -> 3 Wh dynamisch (/0,5 = 6 Wh an der Steckdose)
  const out = attribute({
    wallWh: 20,
    pkgWh: 5,
    secs: 3600,
    idlePkgW: 2,
    efficiency: 0.5,
    cpuByGroup: new Map([
      ['ct:a', 30],
      ['ct:b', 10]
    ]),
    busySecs: 50
  })
  close(out.get('ct:a'), 6 * 0.6)
  close(out.get('ct:b'), 6 * 0.2)
  close(out.get('kernel'), 6 * 0.2)
  close(out.get('base'), 14)
  close([...out.values()].reduce((s, v) => s + v, 0), 20)
})

test('Aufteilung: unter Leerlauf alles Grundlast', () => {
  const out = attribute({ wallWh: 10, pkgWh: 1, secs: 3600, idlePkgW: 2, efficiency: 0.85, cpuByGroup: new Map([['x', 5]]), busySecs: 5 })
  assert.deepEqual([...out.keys()], ['base'])
  close(out.get('base'), 10)
})

test('Leerlauf lernen: Achsenabschnitt der Regression, gedeckelt aufs 5-%-Quantil', () => {
  const rows = []
  for (let i = 0; i < 200; i++) {
    const util = 0.05 + (i % 20) / 100
    rows.push({ util, pkgW: 1.5 + 10 * util })
  }
  close(learnIdlePkgW(rows), 1.5, 1e-6)
  assert.equal(learnIdlePkgW(rows.slice(0, 10)), null)
  // ohne Streuung: Quantil
  const flat = Array.from({ length: 50 }, (_, i) => ({ util: 0.2, pkgW: 3 + (i % 5) / 10 }))
  close(learnIdlePkgW(flat), 3)
})

test('Kalibrierung: Median aus Akku minus Prozessor minus Bildschirm', () => {
  const s = Array.from({ length: 40 }, (_, i) => ({ batW: 8 + (i % 2), pkgW: 4, dispW: 0 }))
  close(calibrateRestW(s), 4.5)
  assert.equal(calibrateRestW(s.slice(0, 10)), null)
})

test('cgroups: Container über Namen, Dienste gruppiert', () => {
  const id = 'd7549264b418a1477459d16b6db23724ffd5e6aa9f113d8fa56205ad13e28652'
  assert.deepEqual(classifyCgroup(`system.slice/docker-${id}.scope`, { [id]: 'crafty-container' }), {
    key: 'ct:crafty-container',
    label: 'Minecraft-Server (Crafty)'
  })
  assert.equal(classifyCgroup(`system.slice/docker-${id}.scope`, {}).label, 'Container d7549264b418')
  assert.equal(classifyCgroup('system.slice/containerd.service').key, 'svc:docker')
  assert.equal(classifyCgroup('system.slice/cron.service').key, 'svc:system')
  assert.equal(classifyCgroup('user.slice').key, 'user')
})

test('Auswertung: Tag, Monat, Hochrechnung und Kosten aus Minutenwerten', () => {
  resetDbForTests()
  // 2 Stunden lang konstant 10 W an der Steckdose, endend jetzt
  const now = new Date(2026, 10, 15, 12, 0, 0).getTime()
  const start = Math.floor(now / 1000) - 7200
  for (let ts = start; ts < start + 7200; ts += 60) {
    const wallWh = (10 * 60) / 3600
    saveMinute(
      { ts, secs: 60, wallWh, pkgWh: wallWh * 0.5, restWh: wallWh * 0.35, displayWh: 0, lossWh: wallWh * 0.15, util: 0.2, onAc: true, src: 'modell' },
      new Map([
        ['base', { label: 'Grundlast', wh: wallWh * 0.6, cpuS: 0 }],
        ['vm:test', { label: 'VM „test“ (LXD)', wh: wallWh * 0.4, cpuS: 6 }]
      ])
    )
  }
  const r = buildReport(now)
  close(r.kpis.today.kwh, 0.02, 1e-9)
  close(r.kpis.today.eur, 0.02 * 0.37, 1e-9)
  close(r.kpis.avgW, 10, 1e-9)
  close(r.kpis.year.projectedKwh, (10 * 8766) / 1000, 1e-9)
  close(r.kpis.month.projectedKwh, (10 * 30 * 24) / 1000, 1e-9) // November: 30 Tage
  assert.equal(r.series.day.length, 24) // 2 h in 5-Minuten-Schritten
  const g = r.breakdown.today.groups
  assert.equal(g[0].key, 'base')
  close(g[1].share, 0.4, 1e-9)
  close(g[1].monthKwh, (4 * 730.5) / 1000, 1e-9)
  assert.equal(r.months[0].month, '2026-11')
  assert.ok(r.hints.some((h) => h.id === 'young'))
  assert.ok(r.hints.some((h) => h.id === 'top' && h.tone === 'action' && h.detail.includes('lxc stop test')))
})

test('Zeiträume Heute / 7 Tage / 30 Tage / Monat rechnen über verschiedene Daten', () => {
  resetDbForTests()
  // Jetzt: 10.12.2026, 12:00 Berlin. 35 Tage Stundenwerte:
  // heute 20 W, die 7 Tage davor 10 W, alles Ältere 5 W.
  const now = new Date(2026, 11, 10, 12, 0, 0).getTime()
  const nowS = now / 1000
  const todayStart = new Date(2026, 11, 10).getTime() / 1000
  const from7 = nowS - 7 * 86400
  for (let ts = nowS - 35 * 86400; ts < nowS; ts += 3600) {
    const w = ts >= todayStart ? 20 : ts >= from7 ? 10 : 5
    saveMinute(
      { ts, secs: 3600, wallWh: w, pkgWh: w / 2, restWh: w / 2, displayWh: 0, lossWh: 0, util: 0.1, onAc: true, src: 'modell' },
      new Map([
        ['base', { label: 'Grundlast', wh: w / 2, cpuS: 0 }],
        ['ct:x', { label: 'X', wh: w / 2, cpuS: 60 }]
      ])
    )
  }
  const b = buildReport(now).breakdown
  // heute: 12 h × 20 W
  close(b.today.kwh * 1000, 240, 1e-6)
  // 7 Tage: 156 h × 10 W (3.12. 12 Uhr bis 10.12. 0 Uhr) + heute
  close(b['7d'].kwh * 1000, 1800, 1e-6)
  // 30 Tage: 7 Tage + 552 h × 5 W
  close(b['30d'].kwh * 1000, 4560, 1e-6)
  // Monat (ab 1.12.): 60 h × 5 W + 156 h × 10 W + heute
  close(b.month.kwh * 1000, 2100, 1e-6)
  close(b.month.eur, 2.1 * 0.37, 1e-9)
  // Hochrechnung je Dienst folgt der Ø-Leistung des Zeitraums: heute 10 W, 30 Tage 4560/720/2 W
  close(b.today.groups.find((g) => g.key === 'ct:x').monthKwh, (10 * 730.5) / 1000, 1e-6)
  close(b['30d'].groups.find((g) => g.key === 'ct:x').monthKwh, ((4560 / 720 / 2) * 730.5) / 1000, 1e-6)
  const r = buildReport(now)
  assert.equal(r.series.days.length, 30)
  assert.deepEqual(r.months.map((m) => m.month), ['2026-12', '2026-11'])
  close(r.kpis.yesterday.kwh * 1000, 240, 1e-6) // 24 h × 10 W
})

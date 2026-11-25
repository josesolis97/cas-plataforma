import type { ReactNode } from 'react'
import { Badge } from './Badge'
import { PARTIAL_STOPS_TEXT } from './snapshot'
import { OUT_OF_SEQUENCE_LABEL } from './status'
import type { Report, ReportRemito, ReportStop } from './report'

// Printable trip report. Presentational: the view model comes from report.ts. Blocks that must not split across
// printed pages (a stop, a remito) carry `break-inside-avoid`.

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2" aria-label={title}>
      <h2 className="border-b border-line-strong pb-1 text-sm font-semibold">{title}</h2>
      {children}
    </section>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-1.5 text-xs">
      <dt className="shrink-0 text-faint">{label}:</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  )
}

function StopBlock({ stop }: { stop: ReportStop }) {
  return (
    <li className="break-inside-avoid space-y-1 rounded-lg border border-line p-2.5">
      <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
        <span className="data">{stop.order}.</span>
        <span className="min-w-0 flex-1">{stop.name}</span>
        {stop.outOfSequence && <Badge meta={{ label: OUT_OF_SEQUENCE_LABEL, tone: 'warn' }} />}
        <Badge meta={stop.status} />
      </div>
      <dl className="space-y-0.5">
        {stop.arrival !== null && <Row label="Llegada">{stop.arrival}</Row>}
        {stop.departure !== null && <Row label="Salida">{stop.departure}</Row>}
        {stop.dwell !== null && <Row label="Permanencia">{stop.dwell}</Row>}
        <Row label="Temperatura">{stop.temp}</Row>
      </dl>
    </li>
  )
}

function RemitoBlock({ remito }: { remito: ReportRemito }) {
  return (
    <li className="break-inside-avoid space-y-1.5 rounded-lg border border-line p-2.5">
      <div className="text-sm font-medium">
        Remito {remito.number} · {remito.customer}
      </div>
      <dl className="space-y-0.5">
        {remito.destination && <Row label="Destino">{remito.destination}</Row>}
        <Row label="Parada de entrega">
          {remito.stop ? (
            <>
              {remito.stop.name}
              {remito.stop.status && ` (${remito.stop.status})`}
              {remito.stop.arrival !== null && ` · Llegada ${remito.stop.arrival}`}
              {remito.stop.departure !== null && ` · Salida ${remito.stop.departure}`}
            </>
          ) : (
            'Sin parada'
          )}
        </Row>
      </dl>
      {remito.lines.length > 0 && (
        <ul className="space-y-1 text-xs">
          {remito.lines.map((l, i) => (
            <li key={i} className="break-inside-avoid">
              <span className="font-medium">{l.product}</span> · {l.quantity}
              {l.unit && ` ${l.unit}`}
              {l.lot && ` · Lote ${l.lot}`} · Temp. requerida: {l.range}
              {l.result && (
                <>
                  {' · '}
                  <Badge meta={l.result} />
                  {l.outOfRange && ` ${l.outOfRange}`}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <Row label="Comprobantes">{remito.files.length > 0 ? remito.files.join(', ') : 'Sin archivos'}</Row>
    </li>
  )
}

export function TripReport({ report }: { report: Report }) {
  const { header, summary, coldChain, stops, remitos, footer } = report
  return (
    <article className="space-y-5 text-sm">
      <header className="space-y-1">
        <h1 className="text-lg font-semibold">{report.title}</h1>
        <p className="text-xs text-muted">{report.disclaimer}</p>
        <dl className="space-y-0.5 pt-1">
          <Row label="Unidad">{header.unit}</Row>
          <Row label="Viaje">#{header.tripId}</Row>
          <Row label="Apertura">
            {header.openedAt} · {header.openedBy}
          </Row>
          <Row label="Cierre">
            {header.closedAt} · {header.closedBy}
          </Row>
          {header.notes && <Row label="Notas">{header.notes}</Row>}
        </dl>
      </header>

      <Section title="Resumen">
        <dl className="space-y-0.5">
          <Row label="Distancia">
            {summary.km}
            {summary.kmNote && ` (${summary.kmNote})`}
          </Row>
          <Row label="Posición inicial">{summary.start}</Row>
          <Row label="Posición final">{summary.end}</Row>
          <Row label="Duración">{summary.duration}</Row>
        </dl>
      </Section>

      <Section title="Cadena de frío">
        {coldChain ? (
          <dl className="space-y-0.5">
            <Row label="Resultado">
              <Badge meta={coldChain.verdict} />
            </Row>
            <Row label="Cobertura">{coldChain.coverage}</Row>
            <Row label="Mínima">{coldChain.min}</Row>
            <Row label="Máxima">{coldChain.max}</Row>
            <Row label="Promedio">{coldChain.avg}</Row>
            <Row label="Huecos">{coldChain.gaps}</Row>
            <Row label="Lecturas">{coldChain.rejected}</Row>
            {coldChain.constantNote && <Row label="Aviso">{coldChain.constantNote}</Row>}
          </dl>
        ) : (
          <p className="text-xs text-faint">Sin datos de temperatura en el registro del cierre.</p>
        )}
      </Section>

      <Section title="Paradas">
        {stops.legacy ? (
          <p className="text-xs text-faint">{stops.text}</p>
        ) : (
          <div className="space-y-2">
            {stops.partial && (
              <p role="status" className="text-xs">
                {PARTIAL_STOPS_TEXT}
              </p>
            )}
            <p className="text-xs text-muted">{stops.minDwell}</p>
            {stops.items.length === 0 ? (
              !stops.partial && <p className="text-xs text-faint">Este viaje no tenía paradas planificadas.</p>
            ) : (
              <ol className="space-y-1.5">
                {stops.items.map((s) => (
                  <StopBlock key={s.order} stop={s} />
                ))}
              </ol>
            )}
          </div>
        )}
      </Section>

      <Section title="Remitos">
        {remitos.length === 0 ? (
          <p className="text-xs text-faint">Este viaje no tiene remitos.</p>
        ) : (
          <ul className="space-y-1.5">
            {remitos.map((r) => (
              <RemitoBlock key={r.number} remito={r} />
            ))}
          </ul>
        )}
      </Section>

      <footer className="break-inside-avoid border-t border-line-strong pt-2 text-[11px] text-faint">
        Generado el {footer.generatedAt} · {footer.snapshotVersion}
      </footer>
    </article>
  )
}

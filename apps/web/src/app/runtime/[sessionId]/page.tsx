import Link from "next/link";
import type { InvestigationSessionSummary } from "@detectives/contracts";

import { RuntimeAuditWorkbench } from "../../../components/runtime-audit-workbench";
import { getInvestigation, listInvestigations } from "../../../lib/api";

export const dynamic = "force-dynamic";

type RuntimeLabPageProps = {
  params: Promise<{
    sessionId: string;
  }>;
};

function formatDateTime(value: string) {
  return new Date(value).toLocaleString("es-AR", {
    dateStyle: "short",
    timeStyle: "short",
  });
}

function formatLastOutcome(summary: InvestigationSessionSummary) {
  return summary.lastOutcome ?? "sin outcome";
}

function describeSessionLink(summary: InvestigationSessionSummary) {
  return `${summary.caseTitle} - ${summary.messageCount} mensajes - ${formatDateTime(summary.updatedAt)}`;
}

function renderSessionLink(
  summary: InvestigationSessionSummary,
  activeSessionId: string,
  index: number,
) {
  return (
    <Link
      className="selector-card selector-card-compact"
      data-active={summary.id === activeSessionId}
      href={`/runtime/${summary.id}`}
      key={summary.id}
    >
      <span className="selector-index">{String(index + 1).padStart(2, "0")}</span>
      <span className="selector-copy">
        <strong>{summary.caseTitle}</strong>
        <span>{summary.id}</span>
        <small>{describeSessionLink(summary)}</small>
      </span>
      <span className="selector-tag">{summary.status}</span>
    </Link>
  );
}

export default async function RuntimeLabPage({ params }: RuntimeLabPageProps) {
  const { sessionId } = await params;

  try {
    const [bootstrap, runtimeSessions] = await Promise.all([
      getInvestigation(sessionId),
      listInvestigations().catch(() => [] as InvestigationSessionSummary[]),
    ]);
    const runtime = bootstrap.session.runtime;
    const currentSessionIndex = runtimeSessions.findIndex(
      (summary) => summary.id === bootstrap.session.id,
    );
    const currentSessionSummary =
      currentSessionIndex >= 0 ? runtimeSessions[currentSessionIndex] : null;
    const moreRecentSession =
      currentSessionIndex > 0 ? runtimeSessions[currentSessionIndex - 1] : null;
    const lessRecentSession =
      currentSessionIndex >= 0 && currentSessionIndex < runtimeSessions.length - 1
        ? runtimeSessions[currentSessionIndex + 1]
        : null;
    const sameCaseSessions = runtimeSessions.filter(
      (summary) =>
        summary.caseId === bootstrap.case.id && summary.id !== bootstrap.session.id,
    );
    const otherRecentSessions = runtimeSessions.filter(
      (summary) =>
        summary.caseId !== bootstrap.case.id && summary.id !== bootstrap.session.id,
    );
    const hasSessionCatalog = runtimeSessions.length > 0;

    return (
      <main className="runtime-lab-shell">
        <section className="hero-panel runtime-lab-hero">
          <div className="runtime-lab-hero-copy">
            <span className="eyebrow">Internal runtime lab</span>
            <h1 className="stage-title">{bootstrap.case.title}</h1>
            <p className="stage-copy">
              Superficie interna dedicada para replay, forks y comparacion de
              checkpoints sobre el thread LangGraph de una sesion puntual.
            </p>
          </div>

          <div className="runtime-lab-actions">
            {moreRecentSession && (
              <Link
                className="button button-secondary button-sm"
                href={`/runtime/${moreRecentSession.id}`}
              >
                Mas reciente
              </Link>
            )}
            {lessRecentSession && (
              <Link
                className="button button-secondary button-sm"
                href={`/runtime/${lessRecentSession.id}`}
              >
                Mas antigua
              </Link>
            )}
            <Link className="button button-secondary button-sm" href="/">
              Volver al escritorio
            </Link>
          </div>

          <div className="runtime-lab-hero-grid">
            <article className="detail-card">
              <span className="detail-label">Sesion</span>
              <div className="runtime-debug-list">
                <div className="runtime-debug-row">
                  <strong>id</strong>
                  <span>{bootstrap.session.id}</span>
                </div>
                <div className="runtime-debug-row">
                  <strong>estado</strong>
                  <span>{bootstrap.session.status}</span>
                </div>
                <div className="runtime-debug-row">
                  <strong>mensajes</strong>
                  <span>{bootstrap.session.messages.length}</span>
                </div>
              </div>
            </article>

            <article className="detail-card">
              <span className="detail-label">Runtime actual</span>
              <div className="runtime-debug-list">
                <div className="runtime-debug-row">
                  <strong>fase</strong>
                  <span>{runtime?.phase ?? "sin runtime"}</span>
                </div>
                <div className="runtime-debug-row">
                  <strong>escena</strong>
                  <span>{runtime?.currentSceneId ?? "sin runtime"}</span>
                </div>
                <div className="runtime-debug-row">
                  <strong>turno</strong>
                  <span>{runtime?.turn ?? 0}</span>
                </div>
              </div>
            </article>

            <article className="detail-card">
              <span className="detail-label">Superficie</span>
              <div className="runtime-debug-list">
                <div className="runtime-debug-row">
                  <strong>contactos</strong>
                  <span>{bootstrap.characters.length}</span>
                </div>
                <div className="runtime-debug-row">
                  <strong>evidencia</strong>
                  <span>{bootstrap.evidence.length}</span>
                </div>
                <div className="runtime-debug-row">
                  <strong>sospechosos</strong>
                  <span>{bootstrap.suspectIds.length}</span>
                </div>
              </div>
            </article>
          </div>
        </section>

        <section className="detail-card runtime-lab-toolbar-panel">
          <div className="detail-header">
            <div>
              <span className="detail-label">Navegacion interna</span>
              <h3>Sesiones recientes</h3>
            </div>
            <div className="runtime-lab-session-actions">
              <span className="selector-tag">
                {currentSessionSummary
                  ? `${currentSessionIndex + 1} / ${runtimeSessions.length}`
                  : `${runtimeSessions.length} recientes`}
              </span>
            </div>
          </div>

          {hasSessionCatalog ? (
            <>
              <p className="runtime-debug-note">
                El lab ya puede saltar a otras sesiones sin volver al escritorio.
                La cadena reciente sigue el orden de actividad (`updatedAt DESC`).
              </p>

              <div className="runtime-session-grid">
                <div className="runtime-session-column">
                  <span className="detail-label">Mismo caso</span>
                  <div className="runtime-debug-list">
                    {currentSessionSummary
                      ? renderSessionLink(currentSessionSummary, bootstrap.session.id, 0)
                      : null}
                    {sameCaseSessions.length > 0 ? (
                      sameCaseSessions
                        .slice(0, 5)
                        .map((summary, index) =>
                          renderSessionLink(summary, bootstrap.session.id, index + 1),
                        )
                    ) : (
                      <p className="runtime-debug-note">
                        No hay otras sesiones recientes para este caso.
                      </p>
                    )}
                  </div>
                </div>

                <div className="runtime-session-column">
                  <span className="detail-label">Otras recientes</span>
                  <div className="runtime-debug-list">
                    {otherRecentSessions.length > 0 ? (
                      otherRecentSessions
                        .slice(0, 6)
                        .map((summary, index) =>
                          renderSessionLink(summary, bootstrap.session.id, index),
                        )
                    ) : (
                      <p className="runtime-debug-note">
                        Todavia no hay sesiones de otros casos para navegar.
                      </p>
                    )}
                  </div>
                </div>
              </div>

              <div className="runtime-debug-grid runtime-debug-grid-compact">
                <article className="detail-card">
                  <span className="detail-label">Sesion activa</span>
                  <div className="runtime-debug-list">
                    <div className="runtime-debug-row">
                      <strong>actualizada</strong>
                      <span>
                        {currentSessionSummary
                          ? formatDateTime(currentSessionSummary.updatedAt)
                          : "sin catalogo"}
                      </span>
                    </div>
                    <div className="runtime-debug-row">
                      <strong>outcome</strong>
                      <span>
                        {currentSessionSummary
                          ? formatLastOutcome(currentSessionSummary)
                          : bootstrap.session.lastOutcome ?? "sin outcome"}
                      </span>
                    </div>
                  </div>
                </article>

                <article className="detail-card">
                  <span className="detail-label">Mas reciente</span>
                  {moreRecentSession ? (
                    <div className="runtime-debug-list">
                      <div className="runtime-debug-row">
                        <strong>sesion</strong>
                        <span>{moreRecentSession.id}</span>
                      </div>
                      <div className="runtime-debug-row">
                        <strong>caso</strong>
                        <span>{moreRecentSession.caseTitle}</span>
                      </div>
                    </div>
                  ) : (
                    <p className="runtime-debug-note">
                      Esta sesion ya esta en la punta reciente del catalogo.
                    </p>
                  )}
                </article>

                <article className="detail-card">
                  <span className="detail-label">Mas antigua</span>
                  {lessRecentSession ? (
                    <div className="runtime-debug-list">
                      <div className="runtime-debug-row">
                        <strong>sesion</strong>
                        <span>{lessRecentSession.id}</span>
                      </div>
                      <div className="runtime-debug-row">
                        <strong>caso</strong>
                        <span>{lessRecentSession.caseTitle}</span>
                      </div>
                    </div>
                  ) : (
                    <p className="runtime-debug-note">
                      No hay una sesion menos reciente dentro del catalogo actual.
                    </p>
                  )}
                </article>
              </div>
            </>
          ) : (
            <p className="runtime-debug-note">
              No se pudo cargar el catalogo de sesiones. El lab sigue disponible
              para la sesion actual.
            </p>
          )}
        </section>

        <section className="runtime-lab-main">
          <RuntimeAuditWorkbench
            characters={bootstrap.characters}
            runtime={runtime}
            sessionId={bootstrap.session.id}
          />
        </section>
      </main>
    );
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "No se pudo cargar la sesion pedida.";

    return (
      <main className="runtime-lab-shell">
        <section className="hero-panel runtime-lab-hero">
          <div className="runtime-lab-hero-copy">
            <span className="eyebrow">Internal runtime lab</span>
            <h1 className="stage-title">Runtime no disponible</h1>
            <p className="stage-copy">
              Esta ruta interna necesita una sesion valida y una API accesible
              para cargar el thread de runtime.
            </p>
          </div>
          <div className="runtime-lab-actions">
            <Link className="button button-secondary button-sm" href="/">
              Volver al escritorio
            </Link>
          </div>
        </section>

        <div className="alert" data-tone="warning">
          {message}
        </div>
      </main>
    );
  }
}

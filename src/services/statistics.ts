import { invoke } from "@tauri-apps/api/core";
import type { Game } from "./games";

type Session = { gameId: string; startedAt: number; endedAt: number; seconds: number };
type Period = "week" | "month";

export function duration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (!minutes) return seconds ? "moins d’une minute" : "0 min";
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} h ${String(minutes % 60).padStart(2, "0")} min` : `${minutes} min`;
}

function dayStart(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function daysAgo(days: number): Date {
  const date = dayStart(new Date());
  date.setDate(date.getDate() - days);
  return date;
}

function secondsBetween(session: Session, start: number, end: number): number {
  const span = session.endedAt - session.startedAt;
  if (span <= 0) return 0;
  const overlap = Math.max(0, Math.min(end, session.endedAt) - Math.max(start, session.startedAt));
  return session.seconds * overlap / span;
}

export async function showStatistics(container: HTMLElement, games: Game[], signal: AbortSignal) {
  let period: Period = "week";
  let sessions: Session[];
  try {
    sessions = await invoke<Session[]>("get_play_sessions");
  } catch {
    if (container.isConnected) container.textContent = "Impossible de charger les statistiques.";
    return;
  }
  if (!container.isConnected || signal.aborted) return;

  function draw() {
    const days = period === "week" ? 7 : 30;
    const start = daysAgo(days - 1).getTime();
    const tomorrow = dayStart(new Date());
    tomorrow.setDate(tomorrow.getDate() + 1);
    const end = tomorrow.getTime();
    const selected = sessions.filter(s => s.endedAt > start && s.startedAt < end);
    const total = selected.reduce((sum, s) => sum + secondsBetween(s, start, end), 0);
    const byGame = new Map<string, number>();
    for (const session of selected) byGame.set(session.gameId, (byGame.get(session.gameId) || 0) + secondsBetween(session, start, end));
    const names = new Map(games.map(game => [game.id, game.name]));
    const ranking = [...byGame].sort((a, b) => b[1] - a[1]).slice(0, 5);
    const buckets = Array.from({ length: days }, (_, i) => {
      const date = daysAgo(days - 1 - i);
      const next = new Date(date);
      next.setDate(next.getDate() + 1);
      const seconds = selected.reduce((sum, s) => sum + secondsBetween(s, date.getTime(), next.getTime()), 0);
      return { date, seconds };
    });
    const max = Math.max(1, ...buckets.map(b => b.seconds));
    container.innerHTML = `
      <div class="stats-tabs">
        <button data-period="week" class="${period === "week" ? "selected" : ""}">7 jours</button>
        <button data-period="month" class="${period === "month" ? "selected" : ""}">30 jours</button>
      </div>
      <div class="stats-summary">
        <div class="settings-card"><span>Temps de jeu</span><strong>${duration(total)}</strong></div>
        <div class="settings-card"><span>Sessions</span><strong>${selected.length}</strong></div>
        <div class="settings-card"><span>Jeux joués</span><strong>${byGame.size}</strong></div>
      </div>
      <div class="settings-card"><h3>Activité quotidienne</h3><div class="stats-chart"></div></div>
      <div class="settings-card"><h3>Jeux les plus joués</h3><div class="stats-ranking"></div></div>
      <div class="settings-card"><h3>Dernières sessions</h3><div class="stats-history"></div></div>
      <p class="scan-status">Les sessions sont comptées pendant que Gaming Hub reste ouvert. Les anciens temps cumulés sans date ne figurent pas dans les graphiques.</p>`;
    container.querySelectorAll<HTMLButtonElement>("[data-period]").forEach(button => {
      button.onclick = () => { period = button.dataset.period as Period; draw(); };
    });
    const chart = container.querySelector(".stats-chart")!;
    buckets.forEach(bucket => {
      const bar = document.createElement("div");
      bar.className = "stats-bar";
      bar.style.height = `${Math.max(2, bucket.seconds / max * 100)}%`;
      bar.title = `${bucket.date.toLocaleDateString("fr-FR")} · ${duration(bucket.seconds)}`;
      chart.append(bar);
    });
    const list = (selector: string, lines: string[]) => {
      const target = container.querySelector(selector)!;
      if (!lines.length) { target.textContent = "Aucune session sur cette période."; return; }
      lines.forEach(line => {
        const row = document.createElement("p");
        row.textContent = line;
        target.append(row);
      });
    };
    list(".stats-ranking", ranking.map(([id, seconds], i) => `${i + 1}. ${names.get(id) || "Jeu retiré"} · ${duration(seconds)}`));
    list(".stats-history", [...selected].sort((a, b) => b.startedAt - a.startedAt).slice(0, 20)
      .map(s => `${names.get(s.gameId) || "Jeu retiré"} · ${new Date(s.startedAt).toLocaleString("fr-FR")} · ${duration(s.seconds)}`));
  }
  draw();
  let refreshing = false;
  let lastRefresh = Date.now();
  window.addEventListener("playtime-changed", async () => {
    if (!container.isConnected || document.hidden || refreshing || Date.now() - lastRefresh < 30000) return;
    refreshing = true;
    lastRefresh = Date.now();
    try {
      sessions = await invoke<Session[]>("get_play_sessions");
      if (container.isConnected && !signal.aborted) draw();
    } catch (error) { console.error("Actualisation des statistiques impossible :", error); }
    finally { refreshing = false; }
  }, { signal });
}

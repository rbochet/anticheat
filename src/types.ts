/** Une modification du texte : à la position p, d caractères retirés puis i inséré. */
export interface EditEvent {
  k: 'e';
  s: number; // numéro d'ordre
  t: number; // heure serveur estimée par le poste (ms)
  p: number;
  d: number;
  i: string;
  kd: number | null; // délai depuis la dernière touche enfoncée ; null = aucune touche
  c?: 1; // correction orthographique choisie dans une aide autorisée
}
/** Saisie suspendue (plein écran quitté, fenêtre inactive). */
export interface SuspendEvent { k: 'sus'; s: number; t: number; r: string }
export interface ResumeEvent { k: 'res'; s: number; t: number }
/** Action bloquée ou fait notable ; n = nombre de caractères concernés. */
export interface IncidentEvent { k: 'x'; s: number; t: number; r: string; n: number }
export type ClientEvent = EditEvent | SuspendEvent | ResumeEvent | IncidentEvent;

/** Fait constaté par le serveur lui-même. */
export interface ServerEvent { t: number; r: string; n: number }

export type Level = 'ok' | 'review' | 'strong';
export interface Signal { level: Level | 'info'; title: string; detail: string; at?: number }
export interface Absence { from: number; to: number; reason: string }
export interface Report {
  level: Level;
  signals: Signal[];
  absences: Absence[];
  incidents: { t: number; r: string; n: number }[];
  metrics: {
    typed: number; deleted: number; finalChars: number; words: number;
    activeMs: number; charsPerMinute: number; medianInterval: number;
    deletionRatio: number; linearRatio: number; longPauses: number; absenceMs: number; corrections: number;
  };
}

export interface ExamRow {
  id: number; code: string; name: string; starts_at: number; ends_at: number;
  instructions: string; subject: string; retention_days: number; created_at: number;
}
export interface SubmissionRow {
  id: number; exam_id: number; first_name: string; last_name: string; name_key: string;
  token_hash: string; status: 'waiting' | 'writing' | 'submitted'; closed_by: string | null;
  joined_at: number; begun_at: number | null; submitted_at: number | null;
  extra_minutes: number; text: string; last_seq: number; last_t: number; chain: string;
  last_seen: number; client_id: string; takeover_until: number; user_agent: string;
  incidents: number; report: string | null;
  allow_menu: number; allow_spell: number; aids_ever: number;
}

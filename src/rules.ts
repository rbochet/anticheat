/** Limites appliquées par le serveur ; la page étudiant applique les mêmes (public/exam.js). */
export const MAX_INSERT = 4; // une touche, un accent composé ou un emoji
export const MAX_DELETE = 200; // évite aussi la perte accidentelle de toute la copie
/**
 * Correction proposée par une aide autorisée : elle peut remplacer la fin d'un
 * mot, mais pas compléter longuement ni insérer une phrase.
 */
export const MAX_CORRECTION = 24;
export const fitsCorrection = (d: number, i: string): boolean =>
  i.length <= Math.min(MAX_CORRECTION, d + MAX_INSERT) && d <= MAX_CORRECTION && !i.includes('\n');
export const CLOCK_TOLERANCE = 5_000;
export const END_TOLERANCE = 3_000;
/** Après la fin, délai pendant lequel des frappes faites avant la fin peuvent encore arriver. */
export const LATE_DELIVERY = 30 * 60_000;

export const INCIDENT_LABELS: Record<string, string> = {
  paste: 'Collage bloqué',
  copy: 'Copie bloquée',
  cut: 'Couper bloqué',
  drop: 'Glisser-déposer bloqué',
  bulk_insert: 'Insertion en bloc annulée',
  bulk_delete: 'Suppression en bloc annulée',
  untrusted: 'Saisie simulée par un script bloquée',
  tamper: 'Texte modifié hors clavier, annulé',
  multi_screen: 'Plusieurs écrans détectés',
  reload: 'Page rechargée ou rouverte',
  device_change: 'Changement de poste autorisé par un surveillant',
  late: 'Frappes reçues en retard (coupure réseau)',
  after_end: 'Frappes reçues après la fin',
  rejected: 'Modification refusée par le serveur',
  clock: 'Horodatage incohérent',
  reopened: 'Copie rouverte par un surveillant',
};
export const SUSPEND_LABELS: Record<string, string> = {
  fullscreen: 'Plein écran quitté',
  blur: 'Autre fenêtre ou application',
  hidden: 'Onglet masqué',
  closed: 'Page fermée',
};

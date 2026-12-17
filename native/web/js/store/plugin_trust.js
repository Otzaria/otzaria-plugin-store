// סימוני האמון של התוספים, וקובץ ה-`.otztrust` שנוסע ליד כל ארכיון.
// פורט של `plugin_trust.dart` ו-`plugin_trust_sidecar.dart`
// (Otzaria_Offline_update).
//
// האתר הוא מקור האמת היחיד ל-`isVerified` ול-`aiTorahContent`, וחותם
// עליהם אסימון (`trustToken`). מחשב מנותק לומד מה אומת **רק** מהקובץ
// `<archive>.otztrust` שליד הארכיון, ואוצריא מאמתת את החתימה בהתקנה.
// כאן אין אימות קריפטוגרפי — רק לא כותבים זבל לקובץ.

export const TRUST_SIDECAR_EXT = '.otztrust';
export const MAX_TRUST_TOKEN_LENGTH = 1024;

/** `<payload>.<signature>`, שניהם base64url בלי ריפוד. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** הנקודה שליד שם התוסף. מאומת גובר על בינה מלאכותית. */
export const TrustMark = Object.freeze({
  verified: 'verified',
  aiTorahContent: 'aiTorahContent',
  none: 'none',
});

/** שתי הלשוניות: מה שצוות אוצריא אישר, וכל השאר. */
export const StoreSection = Object.freeze({
  verified: 'verified',
  independent: 'independent',
});

/** האסימון כפי שהאתר שלח, או `null` כשאינו בצורה הצפויה. */
export function normalizeTrustToken(value) {
  if (typeof value !== 'string') return null;
  const token = value.trim();
  if (token.length === 0 || token.length > MAX_TRUST_TOKEN_LENGTH) return null;
  return TOKEN_SHAPE.test(token) ? token : null;
}

export const trustSidecarPath = (archivePath) =>
  `${archivePath}${TRUST_SIDECAR_EXT}`;

export function trustMarkOf(plugin) {
  if (plugin.isVerified) return TrustMark.verified;
  return plugin.aiTorahContent ? TrustMark.aiTorahContent : TrustMark.none;
}

export const sectionOf = (plugin) =>
  plugin.isVerified ? StoreSection.verified : StoreSection.independent;

/**
 * אתר או מראה ישנים אינם נושאים `isVerified` כלל, ואז אין לשוניות ואין
 * נקודות — אחרת כל החנות הייתה נופלת ל"תוספים עצמאיים".
 */
export const hasTrustMarks = (plugins) =>
  plugins.some((plugin) => plugin.trustMarksKnown);

/**
 * מיישר את הקובץ שליד [archivePath] ל-[token]: כותב, מעדכן, או מוחק כשאין
 * אסימון. קובץ זהה אינו נכתב מחדש. מחזיר `true` כשהדיסק השתנה.
 */
export async function syncTrustSidecar(fs, archivePath, token) {
  const path = trustSidecarPath(archivePath);
  const exists = await fs.fileExists(path);
  if (token === null) {
    if (!exists) return false;
    await fs.remove(path);
    return true;
  }
  if (exists) {
    try {
      if (await fs.readText(path) === token) return false;
    } catch {
      // קובץ שאינו נקרא נכתב מחדש.
    }
  }
  await fs.writeText(path, token);
  return true;
}

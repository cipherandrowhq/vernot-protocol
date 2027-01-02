/**
 * Characters that draw nothing or change the reading direction. In a name shown to other people they
 * let one text pass for another. The joiners (ZWJ, ZWNJ) stay where emoji, Persian and Indic scripts
 * need them, and go when they touch a Latin letter, digit or ASCII sign.
 */
// eslint-disable-next-line no-misleading-character-class
const INVISIBLE = /[\u0080-\u009f\u00ad\u034f\u061c\u115f\u1160\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu;
const JOINERS = /[\u200c\u200d]+/g;
const latin = (c: string | undefined) => c !== undefined && c >= "!" && c <= "\u024f";

export const stripInvisible = (s: string): string => s.replace(INVISIBLE, "").replace(JOINERS, (run, at: number, all: string) => (latin(all[at - 1]) || latin(all[at + run.length]) ? "" : run));

/** Something, an @, something, a dot and something. Written out because a pattern tries every @ again. */
const mail = (word: string): boolean => {
  const at = word.indexOf("@", 1), dot = at < 0 ? -1 : word.indexOf(".", at + 2);
  return dot > 0 && dot < word.length - 1;
};

/** A name holding a web address or an email address. "Booking.com" is a fine name; "booking.com/login" is not. */
export const holdsLink = (s: string): boolean => /:\/\/|\bwww\.|[\p{L}\d-]\.\p{L}{2,}[/?#:]/iu.test(s) || s.split(/\s+/).some(mail);

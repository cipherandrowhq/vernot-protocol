/**
 * Characters that draw nothing or change the reading direction. In a name shown to other people they
 * let one text pass for another. The joiners (ZWJ, ZWNJ) stay where emoji, Persian and Indic scripts
 * need them, and go when they touch a Latin letter, digit or ASCII sign.
 */
// eslint-disable-next-line no-misleading-character-class
const INVISIBLE = /[\u0080-\u009f\u00ad\u034f\u061c\u115f\u1160\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu;
const LATIN_JOINER = /(?<=[!-\u024f])[\u200c\u200d]+|[\u200c\u200d]+(?=[!-\u024f])/g;

export const stripInvisible = (s: string): string => s.replace(INVISIBLE, "").replace(LATIN_JOINER, "");

/** A name holding a web address or an email address. "Booking.com" is a fine name; "booking.com/login" is not. */
export const holdsLink = (s: string): boolean => /:\/\/|\bwww\.|[\p{L}\d-]\.\p{L}{2,}[/?#:]|\S@\S+\.\S/iu.test(s);

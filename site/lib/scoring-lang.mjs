// Per-language removal of the message scoring mentions that remain in translated pages (the English rules in
// scoring.mjs only know English). Each language gives the scoring term T (with its "optional"/article words),
// its "and/or/nor" words C, and, for the fraud and AML page, the step text to drop.
// Rules, in order: a sentence about scoring on the fraud page; "<sep> <conj> T"; "<sep> T" at the end of a list.
// Changing a translation's scoring wording means changing its entry here; SCORING=1 shows everything again.
const SEP = "[,，、;；،]";
export const SCORING_LANG = {
  ar: { C: "(?:ولا|أو|و)", T: "تقييم(?: اختياري)?(?: الرسائل| للرسائل)", step: "؛ ويُقيَّم المحتوى" },
  cs: { C: "(?:ani|nebo|a)", T: "(?:volitelné )?hodnocení zpráv", step: "; obsah ohodnocen" },
  de: { C: "(?:oder|und)", T: "(?:die |optionale )?(?:optionale )?Nachrichtenbewertung", step: "; Inhalt bewertet" },
  es: { C: "(?:ni|o|y)", T: "(?:la |una )?puntuación(?: opcional)? de mensajes", step: "; contenido puntuado" },
  fr: { C: "(?:ni|ou|et)", T: "(?:la |une )?notation (?:facultative(?: des messages)?|des messages)", step: " ; contenu noté" },
  he: { C: "(?:או|ו)", T: "(?:ניקוד|דירוג) הודעות(?: אופציונלי)?", step: "; התוכן מקבל ציון" },
  hi: { C: "(?:या|और)", T: "(?:वैकल्पिक )?(?:संदेश(?: की)? )?स्कोरिंग", step: "; कंटेंट स्कोर किया गया" },
  id: { C: "(?:atau|dan)", T: "penilaian pesan(?: opsional)?", step: "; konten diberi skor" },
  it: { C: "(?:né|o|e)", T: "(?:la |una )?valutazione(?: opzionale)? dei messaggi", step: "; contenuto valutato" },
  ja: { C: "(?:および|や|と)", T: "(?:オプションの|任意の)?(?:メッセージ(?:の)?)?スコアリング", step: "、内容をスコアリングします", fraudSentence: "また、メッセージのスコアリングが[^。<]*。" },
  ko: { C: "(?:과|와|및)", T: "(?:선택 사항인 |선택적 )?메시지 (?:점수 평가|점수화|채점)", step: "고, 콘텐츠에 점수를 매김", stepTo: "음", fraudTail: "생기며, 메시지 점수화는[^.<]*\\.", fraudTailTo: "생깁니다." },
  ms: { C: "(?:atau|dan)", T: "pemarkahan(?: mesej)?(?: pilihan)?", step: "; kandungan dinilai" },
  nl: { C: "(?:of|en)", T: "(?:de |optionele )?(?:optionele )?berichtscor\\w+", step: "; inhoud gescoord" },
  pl: { C: "(?:ani|lub|oraz|i|a)", T: "(?:opcjonalna |opcjonalną )?ocen[aęy] wiadomości", step: "; treść oceniona punktowo" },
  pt: { C: "(?:nem|ou|e)", T: "(?:a |uma )?pontuação(?: opcional)? de mensagens", step: "; conteúdo pontuado" },
  ro: { C: "(?:sau|ori|și)", T: "evaluarea(?: opțională a)? mesajelor", step: "; conținut scorat" },
  ru: { C: "(?:или|и)", T: "(?:необязательная )?оценк\\p{L}+ сообщений", step: "; содержимое оценено" },
  sv: { C: "(?:eller|och)", T: "(?:valfri )?meddelandebedömning", step: "; innehållet poängsatt" },
  th: { C: "(?:หรือ|และ)", T: "การให้คะแนนข้อความ(?:แบบเลือกใช้ได้|แบบเลือกใช้|ที่เลือกใช้ได้|แบบเลือกได้)?", step: " และให้คะแนนเนื้อหา" },
  tr: { C: "(?:ya da|veya|ve)", T: "(?:isteğe bağlı )?mesaj puanlama(?:yı|sı)?", step: "; içerik puanlanır" },
  uk: { C: "(?:або|і|й|та|а)", T: "(?:необов[’'ʼ]язкова )?оцінк\\p{L}+ повідомлень", step: "; вміст оцінено" },
  vi: { C: "(?:hoặc|hay|và)", T: "(?:việc )?chấm điểm thông điệp(?: tùy chọn)?", step: "; nội dung được chấm điểm" },
  "zh-Hans": { C: "(?:以及|和|与|或)", T: "(?:可选的)?消息评分", step: "；对内容打分" },
  "zh-Hant": { C: "(?:以及|而|與|和|或)", T: "(?:選用的|可選的)?訊息評分", step: "；內容已評分" },
};
const re = (src, flags = "gu") => new RegExp(src, flags);
// Languages written without spaces between words: the conjunction can sit right against its neighbours.
const NOSPACE = new Set(["ja", "ko", "th", "zh-Hans", "zh-Hant", "he", "ar"]);
const compiled = Object.fromEntries(Object.entries(SCORING_LANG).map(([l, x]) => [l, {
  step: x.step, stepTo: x.stepTo || "",
  fraudSentence: x.fraudSentence && re(x.fraudSentence),
  fraudTail: x.fraudTail && re(x.fraudTail),
  fraudTailTo: x.fraudTailTo || "",
  fraudClause: re(`(?:${SEP}\\s*|\\s+)(?:${x.C}\\s*)?${x.T}[^.<。।]*`),
  conj: re(`(?:\\s*${SEP}\\s*|\\s+|(?<=[)）」』”»])${NOSPACE.has(l) ? "|" : ""})${x.C}\\s*${x.T}`),
  tail: re(`\\s*${SEP}\\s*${x.T}${NOSPACE.has(l) ? "" : "(?=[\\s.。।<|)])"}`),
  bare: re(`\\s+${x.T}(?=<|\\s*\\|)`),
}]));
// path: the output path of the page (the first segment is the language code).
export function hideScoringLang(s, path = "") {
  const lang = path.split("/")[0], c = compiled[lang];
  if (!c) return s;
  const fraud = /industries\/fraud-aml/.test(path);
  if (fraud) {
    if (c.fraudSentence) s = s.replace(c.fraudSentence, "");
    if (c.fraudTail) s = s.replace(c.fraudTail, c.fraudTailTo);
    if (c.step) s = /\.html$/.test(path) ? s.split(c.step + "</span>").join(c.stepTo + "</span>") : s.split(c.step).join(c.stepTo);
    s = s.replace(c.fraudClause, "");
  }
  return s.replace(c.conj, "").replace(c.tail, "").replace(c.bare, "");
}

// Which dated posts are out. The day is New York's; POSTS_ASOF=YYYY-MM-DD builds the site as of another day.
export const today = () => process.env.POSTS_ASOF || new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
export const isDue = (date, day = today()) => date <= day;

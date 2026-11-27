import postgres from 'postgres';

export const connect = (url) => postgres(url, { onnotice: () => {} });
export const migrate = (sql) => sql.file(new URL('./schema.sql', import.meta.url).pathname);

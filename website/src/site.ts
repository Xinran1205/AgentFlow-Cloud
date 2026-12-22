export type Language = 'en' | 'zh-CN';
export const repo = 'https://github.com/Xinran1205/AgentFlow-Cloud';
export const base = import.meta.env.BASE_URL;
export const logo = base + 'keplith.svg';

export function routes() {
  return [
    { params: { locale: undefined }, props: { lang: 'en' as const } },
    { params: { locale: 'zh' }, props: { lang: 'zh-CN' as const } },
  ];
}

export function links(lang: Language) {
  const home = lang === 'en' ? base : base + 'zh/';
  return { home, docs: home + 'docs/', flow: home + '#how-it-works', dev: home + '#developers' };
}

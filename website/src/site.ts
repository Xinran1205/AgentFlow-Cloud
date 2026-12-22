export type Language = 'en' | 'zh-CN';
export const repo = 'https://github.com/Xinran1205/AgentFlow-Cloud';

export function routes() {
  return [
    { params: { locale: undefined }, props: { lang: 'en' as const } },
    { params: { locale: 'zh' }, props: { lang: 'zh-CN' as const } },
  ];
}

export function links(lang: Language) {
  const home = lang === 'en' ? '/' : '/zh/';
  return { home, docs: home + 'docs/', flow: home + '#how-it-works', dev: home + '#developers' };
}

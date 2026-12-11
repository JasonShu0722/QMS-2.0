import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Search } from 'lucide-react';
import type { components } from '@qms/contracts';
import './user-guide.css';

export type GuideArticle = components['schemas']['UserGuideArticleDto'];
type GuideArticleGroup = GuideArticle['group'];
type GuideArticleSection = GuideArticle['sections'][number];

export interface UserGuidePageProps {
  articles: GuideArticle[];
  slug?: string;
}

const GROUPS: Array<{ key: GuideArticleGroup; label: string }> = [
  { key: 'account', label: '账号与工作台' },
  { key: 'process', label: '制程质量' },
  { key: 'customer', label: '客户质量' },
];

// 台账文章底部的 8D 衔接入口映射
const LEDGER_NEXT_MAP: Record<string, { to: string; title: string; desc: string }> = {
  'process-defect-ledger': {
    to: '/help/process-followup#8d',
    title: '继续查看：制程 8D 发起说明',
    desc: '完成不良品台账来源核对后，按权限进入制程 8D 发起与问题跟进。',
  },
  'customer-ledger': {
    to: '/help/customer-followup#8d',
    title: '继续查看：客诉 8D 发起说明',
    desc: '完成客诉台账登记或核对后，查看客诉 8D 草稿、正式发单与跟进说明。',
  },
};

function decodeSafe(value?: string): string {
  if (!value) return '';
  try {
    return decodeURIComponent(value).trim();
  } catch {
    return value.trim();
  }
}

function buildPath(slug: string, sectionId?: string): string {
  const base = `/help/${encodeURIComponent(slug)}`;
  return sectionId ? `${base}#${encodeURIComponent(sectionId)}` : base;
}

export function UserGuidePage({ articles, slug }: UserGuidePageProps) {
  const currentSlug = useMemo(() => decodeSafe(slug), [slug]);
  const [query, setQuery] = useState('');

  const grouped = useMemo(
    () =>
      GROUPS.map((g) => ({
        ...g,
        items: articles.filter((item) => item.group === g.key),
      })).filter((g) => g.items.length > 0),
    [articles],
  );

  const currentArticle = useMemo(
    () => (currentSlug ? articles.find((item) => item.slug === currentSlug) : undefined),
    [articles, currentSlug],
  );
  const isInvalidSlug = Boolean(currentSlug && !currentArticle);

  useEffect(() => {
    document.title = currentArticle ? `${currentArticle.title} · QMS 2.0 使用指南` : 'QMS 2.0 使用指南';
  }, [currentArticle]);

  // 首页检索：匹配标题、别名、入口、短引导及各小节内容
  const searchResults = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return [];
    return articles
      .map((article) => {
        const matchedSections = article.sections.filter((sec) => {
          const text = [sec.title, sec.intro ?? '', ...(sec.steps ?? []), sec.note ?? '']
            .join(' ')
            .toLowerCase();
          return tokens.some((t) => text.includes(t));
        });
        const fullText = [
          article.title,
          article.summary,
          article.entryLabel,
          ...article.aliases,
          ...article.sections.flatMap((s) => [s.title, s.intro ?? '', ...(s.steps ?? []), s.note ?? '']),
        ]
          .join(' ')
          .toLowerCase();
        if (!tokens.every((t) => fullText.includes(t))) return null;
        return { article, matchedSections };
      })
      .filter((item): item is { article: GuideArticle; matchedSections: GuideArticleSection[] } => item !== null);
  }, [articles, query]);

  // 切换文章或带有章节锚点进入时自动定位
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncPosition = () => {
      const hashId = decodeSafe(window.location.hash.replace(/^#/, ''));
      if (currentArticle && hashId) {
        const target = document.getElementById(hashId);
        if (target) {
          window.requestAnimationFrame(() => target.scrollIntoView({ block: 'start' }));
          return;
        }
      }
      window.scrollTo({ top: 0 });
    };
    syncPosition();
    window.addEventListener('hashchange', syncPosition);
    return () => window.removeEventListener('hashchange', syncPosition);
  }, [currentArticle]);

  const groupLabel = currentArticle
    ? GROUPS.find((g) => g.key === currentArticle.group)?.label ?? ''
    : '';
  const ledgerNext = currentArticle ? LEDGER_NEXT_MAP[currentArticle.slug] : undefined;

  const renderNav = () => (
    <nav className="qms-guide-nav" aria-label="使用指南分组目录">
      <Link
        to="/help"
        className={`qms-guide-nav-link${!currentSlug ? ' is-active' : ''}`}
        aria-current={!currentSlug ? 'page' : undefined}
      >
        使用指南首页
      </Link>
      {grouped.map((group) => (
        <div key={group.key} className="qms-guide-nav-group">
          <div className="qms-guide-nav-heading">{group.label}</div>
          <ul className="qms-guide-nav-list">
            {group.items.map((item) => {
              const active = currentArticle?.slug === item.slug;
              return (
                <li key={item.slug}>
                  <Link
                    to={buildPath(item.slug)}
                    className={`qms-guide-nav-link${active ? ' is-active' : ''}`}
                    aria-current={active ? 'page' : undefined}
                  >
                    {item.title}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );

  return (
    <div className="qms-guide">
      <header className="qms-guide-header">
        <div className="qms-guide-header-inner">
          <Link to="/help" className="qms-guide-brand">
            QMS 2.0 使用指南
          </Link>
          {currentArticle && (
            <Link to="/help" className="qms-guide-back-link">
              返回首页检索
            </Link>
          )}
        </div>
      </header>

      <div className="qms-guide-layout">
        <details className="qms-guide-mobile-nav">
          <summary>目录导航</summary>
          <div className="qms-guide-mobile-nav-body">{renderNav()}</div>
        </details>

        <aside className="qms-guide-sidebar">{renderNav()}</aside>

        <main className="qms-guide-main">
          {articles.length === 0 ? (
            <section className="qms-guide-empty">
              <h1>暂无可用的使用指南</h1>
              <p>当前未加载到指南内容，请稍后刷新页面或联系系统管理员。</p>
            </section>
          ) : isInvalidSlug ? (
            <section className="qms-guide-empty" aria-live="polite">
              <h1>该指南链接已失效或不存在</h1>
              <p>未能找到标识为“{currentSlug}”的使用指南，请返回首页或通过左侧目录重新选择。</p>
              <Link to="/help" className="qms-guide-btn">
                返回使用指南首页
              </Link>
            </section>
          ) : !currentArticle ? (
            <div className="qms-guide-home">
              <header className="qms-guide-home-head">
                <h1>QMS 2.0 使用指南</h1>
                <p>按业务领域查阅菜单入口、核对步骤与办理要点。</p>
              </header>

              <section className="qms-guide-search" aria-label="检索指南">
                <label className="qms-guide-search-field">
                  <Search size={15} aria-hidden="true" />
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜索标题、别名、入口或小节关键词"
                    aria-label="搜索使用指南"
                  />
                </label>

                {query.trim() && (
                  <div className="qms-guide-search-results" aria-live="polite">
                    {searchResults.length === 0 ? (
                      <p className="qms-guide-no-result">未找到与“{query.trim()}”相关的指南内容。</p>
                    ) : (
                      <ul className="qms-guide-result-list">
                        {searchResults.map(({ article, matchedSections }) => (
                          <li key={article.slug} className="qms-guide-result-item">
                            <Link to={buildPath(article.slug)} className="qms-guide-result-title">
                              {article.title}
                            </Link>
                            <p className="qms-guide-result-desc">{article.summary}</p>
                            {matchedSections.length > 0 && (
                              <div className="qms-guide-result-anchors">
                                {matchedSections.map((sec) => (
                                  <Link
                                    key={sec.id}
                                    to={buildPath(article.slug, sec.id)}
                                    className="qms-guide-anchor-link"
                                  >
                                    #{sec.title}
                                  </Link>
                                ))}
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </section>

              <div className="qms-guide-home-groups">
                {grouped.map((group) => (
                  <section key={group.key} className="qms-guide-home-group">
                    <h2>{group.label}</h2>
                    <div className="qms-guide-card-grid">
                      {group.items.map((item) => (
                        <article key={item.slug} className="qms-guide-card">
                          <Link to={buildPath(item.slug)} className="qms-guide-card-title">
                            {item.title}
                          </Link>
                          <div className="qms-guide-card-entry">{item.entryLabel}</div>
                          <p className="qms-guide-card-summary">{item.summary}</p>
                        </article>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            </div>
          ) : (
            <article className="qms-guide-article">
              <div className="qms-guide-crumb">
                <Link to="/help">使用指南</Link>
                <span aria-hidden="true">/</span>
                <span>{groupLabel}</span>
              </div>

              <header className="qms-guide-article-head">
                <h1>{currentArticle.title}</h1>
                <p className="qms-guide-article-summary">{currentArticle.summary}</p>
                <dl className="qms-guide-meta">
                  <div>
                    <dt>入口</dt>
                    <dd>{currentArticle.entryLabel}</dd>
                  </div>
                  <div>
                    <dt>版本</dt>
                    <dd>{currentArticle.version}</dd>
                  </div>
                </dl>
              </header>

              {currentArticle.sections.length > 1 && (
                <nav className="qms-guide-toc" aria-label="本页章节">
                  <span className="qms-guide-toc-label">本页章节</span>
                  <div className="qms-guide-toc-links">
                    {currentArticle.sections.map((sec) => (
                      <a key={sec.id} href={`#${encodeURIComponent(sec.id)}`} className="qms-guide-anchor-link">
                        {sec.title}
                      </a>
                    ))}
                  </div>
                </nav>
              )}

              <div className="qms-guide-sections">
                {currentArticle.sections.map((sec) => (
                  <section key={sec.id} id={sec.id} className="qms-guide-section">
                    <h2>
                      <a href={`#${encodeURIComponent(sec.id)}`} className="qms-guide-section-anchor">
                        {sec.title}
                      </a>
                    </h2>
                    {sec.intro && <p className="qms-guide-section-intro">{sec.intro}</p>}
                    {sec.steps && sec.steps.length > 0 && (
                      <ol className="qms-guide-steps">
                        {sec.steps.map((step, index) => (
                          <li key={`${sec.id}-${index}`}>{step}</li>
                        ))}
                      </ol>
                    )}
                    {sec.note && <p className="qms-guide-note">{sec.note}</p>}
                    {sec.screenshotAlt && <figure className="qms-guide-screenshot">
                      <img src={`/api/v1/workbench/guide/${currentArticle.slug}/screenshots/${sec.id}`} alt={sec.screenshotAlt} loading="lazy" />
                      <figcaption>{sec.screenshotAlt}（演示数据）</figcaption>
                    </figure>}
                  </section>
                ))}
              </div>

              {ledgerNext && (
                <aside className="qms-guide-next" aria-label="后续流程衔接">
                  <Link to={ledgerNext.to} className="qms-guide-next-link">
                    <strong>{ledgerNext.title}</strong>
                    <span>{ledgerNext.desc}</span>
                  </Link>
                </aside>
              )}
            </article>
          )}
        </main>
      </div>
    </div>
  );
}

export default UserGuidePage;

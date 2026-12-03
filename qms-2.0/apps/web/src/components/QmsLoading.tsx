import type { CSSProperties } from 'react';
import { useLanguage } from '../i18n/Language';
import { qmsLoadingDelay, qmsLoadingGlyphs } from './qms-loading-glyphs';
import './qms-loading.css';

export function QmsLoadingMark({ className, style, announce = false }: { className?: string; style?: CSSProperties; announce?: boolean } = {}) {
  const { locale } = useLanguage();
  return <span className={className ? `qms-loading-matrix ${className}` : 'qms-loading-matrix'} style={style} aria-hidden={announce ? undefined : true} data-qms-loading-mark>
    {announce && <span className="qms-loading-reader">{locale === 'en-US' ? 'Loading' : '正在加载'}</span>}
    {qmsLoadingGlyphs.map((glyph, letter) => <span className="qms-loading-glyph" key={letter}>
      {glyph.map((dot, index) => <span
        key={index}
        className={dot === '1' ? 'qms-loading-lit' : undefined}
        style={dot === '1' ? { animationDelay: qmsLoadingDelay(letter, index) } : undefined}
      />)}
    </span>)}
  </span>;
}

export function QmsLoading({ label = '正在加载', size = 'region' }: { label?: string; size?: 'page' | 'region' | 'inline' }) {
  return <span className={`qms-loading-${size}`} role="status" aria-label={label}>
    <QmsLoadingMark />
    <span>{label}</span>
  </span>;
}

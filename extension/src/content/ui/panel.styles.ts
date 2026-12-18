import theme from '../../styles/odos-theme.css?inline';

/** The review is rendered inside a shadow root on the employer's page. */
export const PANEL_CSS = theme + `
  :host {
    all: initial !important;
    position: fixed !important;
    inset: auto 16px 16px auto !important;
    display: block !important;
    z-index: 2147483647 !important;
    max-inline-size: calc(100vw - 32px) !important;
    pointer-events: none !important;
    direction: ltr;
  }
  *, *::before, *::after { box-sizing: border-box; }
  [hidden] { display: none !important; }
  h2, h3, p, dl, dd, ul { margin: 0; }
  button, input, select, summary, textarea { font: inherit; }
  button, summary { cursor: pointer; }
  button:disabled { cursor: wait; opacity: .7; }
  :focus-visible { outline: 3px solid var(--odos-plum); outline-offset: 2px; }
  summary { padding-block: 8px; font-size: 13px; font-weight: 600; }
  summary:hover, .text-btn:hover { text-decoration: underline; text-underline-offset: 3px; }
  .odos-panel {
    pointer-events: auto;
    color-scheme: light;
    display: flex;
    flex-direction: column;
    inline-size: min(400px, calc(100vw - 32px));
    max-block-size: min(760px, calc(100vh - 32px));
    max-block-size: min(760px, calc(100dvh - 32px));
    overflow: hidden;
    border: 1px solid var(--odos-rule);
    border-radius: 15px;
    background: var(--odos-surface);
    color: var(--odos-ink);
    box-shadow: 0 12px 42px #30233726, 0 2px 8px #30233712;
    font: 400 14px/1.45 var(--odos-sans);
    text-align: start;
    overflow-wrap: anywhere;
  }
  .odos-header {
    flex: none; display: flex; align-items: center; gap: 10px;
    padding: 10px 12px 10px 18px; background: var(--odos-paper);
    border-block-end: 1px solid var(--odos-rule);
  }
  .odos-wordmark { flex: none; color: var(--odos-rail); font: 26px/1.1 var(--odos-serif); letter-spacing: -.055em; }
  .panel-context { color: var(--odos-muted); font-size: 12px; line-height: 1.35; border-inline-start: 1px solid var(--odos-rule); padding-inline-start: 10px; }
  .header-actions { display: flex; margin-inline-start: auto; }
  .icon-btn { flex: none; inline-size: 30px; block-size: 30px; border: 0; border-radius: 5px; background: transparent; color: var(--odos-muted); font-size: 20px; line-height: 1; }
  .icon-btn:hover { background: #e9e3e9; color: var(--odos-ink); }
  .odos-panel-collapsed { inline-size: max-content; max-inline-size: 100%; }
  .odos-panel-collapsed .odos-header { border: 0; }
  #panel-content { min-block-size: 0; display: flex; flex-direction: column; }
  .odos-body { min-block-size: 0; padding: 18px 20px 12px; overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; }
  .odos-body h2 { color: var(--odos-rail); font: 27px/1.13 var(--odos-serif); letter-spacing: -.035em; text-wrap: balance; }
  progress { appearance: none; display: block; inline-size: 100%; block-size: 4px; border: 0; margin-block: 12px 5px; overflow: hidden; border-radius: 8px; background: #e9e3e9; }
  progress::-webkit-progress-bar { background: #e9e3e9; }
  progress::-webkit-progress-value { background: var(--odos-plum); }
  progress::-moz-progress-bar { background: var(--odos-plum); }
  progress:indeterminate { background: linear-gradient(90deg, #e9e3e9 0 35%, var(--odos-plum) 35% 65%, #e9e3e9 65%) 0 0 / 300% 100%; animation: odos-working 1.4s linear infinite; }
  progress:indeterminate::-webkit-progress-bar { background: transparent; }
  @keyframes odos-working { from { background-position: 100% 0; } to { background-position: 0 0; } }
  @media (prefers-reduced-motion: reduce) { progress:indeterminate { animation: none; } }
  .review-count, .page-status-msg, .tool-meta, .field-meta, .field-info { font-size: 12px; color: var(--odos-muted); }
  .field-list { padding: 0; list-style: none; }
  .field-item { min-inline-size: 0; padding-block: 14px; border-block-end: 1px solid var(--odos-rule); }
  .question-kind { color: var(--odos-amber); font-size: 12px; font-weight: 650; }
  .question-kind::before { content: ''; display: inline-block; inline-size: 6px; block-size: 6px; margin-inline-end: 6px; border-radius: 50%; background: currentColor; vertical-align: .1em; }
  .optional-kind { color: var(--odos-muted); }
  .field-title { display: block; margin-block-start: 4px; color: var(--odos-ink); font: 640 15px/1.4 var(--odos-sans); white-space: normal; }
  .field-meta { display: block; margin-block-start: 5px; line-height: 1.5; }
  .answer-comparison { margin-block-start: 8px; background: var(--odos-paper); border-radius: 7px; padding: 8px 10px; font-size: 13px; }
  .answer-comparison div { display: grid; grid-template-columns: minmax(62px, .65fr) minmax(0, 1.35fr); gap: 8px; }
  .answer-comparison div + div { margin-top: 4px; }
  .answer-comparison dt { color: var(--odos-muted); }
  .answer-comparison dd, .verified-value, .learn-a, .offer-a { white-space: pre-wrap; }
  .question-actions, .tools-actions, .fill-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; }
  .question-actions { margin-block-start: 5px; }
  .choice-list { list-style: none; padding: 0; display: grid; gap: 8px; margin-top: 14px; }
  .choice-btn { width: 100%; display: grid; gap: 2px; text-align: start; padding: 10px 12px; border: 1px solid var(--odos-rule); border-radius: 8px; background: transparent; color: inherit; font: inherit; cursor: pointer; }
  .choice-btn:hover, .choice-btn:focus-visible { border-color: var(--odos-rail); }
  .odos-character { position: relative; flex: none; inline-size: 24px; block-size: 24px; color: var(--odos-plum); }
  .odos-character span { position: absolute; inset: 0; }
  .odos-character b { position: absolute; inset: 0 10.5px; border-radius: 3px; background: currentColor; }
  .odos-character b:nth-child(2) { transform: rotate(45deg) scaleY(.84); }
  .odos-character b:nth-child(3) { transform: rotate(90deg); }
  .odos-character b:nth-child(4) { transform: rotate(135deg) scaleY(.84); }
  .odos-character i {
    position: absolute; inset: 6px; border-radius: 50%;
    background: radial-gradient(circle at 32% 47%, #fff 0 1.2px, #fff0 1.6px), radial-gradient(circle at 68% 47%, #fff 0 1.2px, #fff0 1.6px), currentColor;
  }
  /* Asking is the plain mark, standing still: the card is the thing to look at. Idle is Odos at work. */
  .odos-character[data-state="idle"] span { animation: odos-character-turn 16s linear infinite; }
  .odos-character[data-state="idle"] i { animation: odos-character-nod 3.2s ease-in-out infinite; }
  .odos-character[data-state="done"] span { animation: odos-character-pop .5s ease-out 1; }
  .odos-character[data-state="done"] i {
    background: linear-gradient(#fff, #fff) 22% 47% / 3px 1.2px no-repeat, linear-gradient(#fff, #fff) 78% 47% / 3px 1.2px no-repeat, currentColor;
  }
  .odos-character[data-state="problem"] { color: var(--odos-amber); }
  .odos-character[data-state="problem"] span { transform: rotate(22.5deg); }
  @keyframes odos-character-turn { to { transform: rotate(360deg); } }
  @keyframes odos-character-nod { 0%, 70%, 100% { transform: none; } 80% { transform: translateY(1px); } }
  @keyframes odos-character-pop { 0% { transform: scale(.7); } 60% { transform: scale(1.12); } 100% { transform: none; } }
  @media (prefers-reduced-motion: reduce) { .odos-character span, .odos-character i { animation: none !important; } }
  .odos-bubble {
    /* The ring is a shadow, not padding: clamped text would show a third line through padding. */
    min-inline-size: 0; margin: 4px; padding: 0 6px; border: 0; border-radius: 6px;
    box-shadow: 0 0 0 3px var(--odos-surface), 0 0 0 4px var(--odos-rule);
    background: var(--odos-surface); color: var(--odos-ink); font-size: 12.5px;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere;
  }
  .odos-panel-collapsed .odos-bubble { box-shadow: none; background: transparent; padding: 0; color: var(--odos-muted); }
  .card-line { display: grid; gap: 6px; margin-block-end: 12px; }
  .card-value { padding: 7px 8px; border: 1px solid var(--odos-rule); border-radius: 6px; font-size: 13px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .card-empty { color: var(--odos-muted); border-style: dashed; }
  .card-choices { display: grid; gap: 4px; }
  .card-choices label { display: flex; align-items: start; gap: 8px; padding: 6px 8px; border: 1px solid var(--odos-rule); border-radius: 6px; font-size: 13px; cursor: pointer; }
  .card-choices label:has(input:checked) { border-color: var(--odos-plum); }
  .card-choices input { margin: 2px 0 0; accent-color: var(--odos-plum); }
  .answer-tag { margin-inline-start: 6px; padding: 1px 6px; border-radius: 9px; background: #efe9f0; color: var(--odos-plum); font-size: 11px; font-weight: 600; white-space: nowrap; }
  .answer-tag[data-decision="edited"] { background: #f9f3e8; color: var(--odos-amber); }
  .answer-tag[data-decision="skipped"] { background: #eee; color: var(--odos-muted); }
  .earlier-row { display: grid; gap: 2px; padding-block: 8px; }
  .earlier-row .field-title { font-size: 13px; margin: 0; }
  .offer-was { color: var(--odos-muted); font-size: 12px; }
  .card-notice { padding: 8px 10px; margin-block-end: 10px; background: #f9f3e8; border-radius: 7px; color: var(--odos-amber); font-size: 13px; }
  .card-actions { margin-block: 4px 6px; }
  .choice-hint { font-size: 11px; font-weight: 400; color: var(--odos-muted); margin-inline-start: 6px; }
  .set-line .text-btn { margin-inline-start: 6px; }
  .text-btn { min-height: 28px; border: 0; background: transparent; color: var(--odos-muted); padding: 2px 0; text-align: start; font-size: 12px; text-decoration: underline; text-underline-offset: 3px; }
  .go-btn { color: var(--odos-plum); font-weight: 650; text-decoration: none; }
  .answer-editor { margin-block-start: 2px; }
  .answer-editor summary { display: list-item; inline-size: fit-content; padding-block: 4px; min-height: 24px; font-size: 12px; font-weight: 500; color: var(--odos-plum); }
  .inline-answer { display: grid; gap: 8px; margin-top: 4px; padding: 10px; border: 1px solid var(--odos-rule); border-radius: 7px; }
  .odos-panel :is(input:not([type="checkbox"]), select, textarea) { min-inline-size: 0; width: 100%; border: 1px solid #938792; border-radius: 6px; padding: 7px 8px; font-size: 13px; background: var(--odos-surface); color: var(--odos-ink); }
  .odos-panel textarea { resize: vertical; }
  .inline-answer label, .search-label, .document-choice { font-size: 12px; color: var(--odos-muted); }
  .inline-answer label select, .document-choice select, .search-label input { margin-block-start: 4px; }
  .odos-panel .primary-btn, .fill-actions button, .receipt button.secondary {
    border: 1px solid var(--odos-plum); border-radius: 7px; background: var(--odos-plum);
    color: white; font-size: 13px; font-weight: 650; min-height: 34px; padding: 6px 12px;
  }
  .odos-panel .primary-btn:hover, .fill-actions button:hover { background: var(--odos-rail); }
  .fill-actions button.secondary, .receipt button.secondary { background: white; color: var(--odos-plum); }
  .fill-actions button.secondary:hover, .receipt button.secondary:hover { background: var(--odos-paper); }
  #verified-answers summary { color: var(--odos-teal); }
  #review-tools summary, #application-documents summary { color: var(--odos-muted); font-weight: 500; }
  #verified-answers, #application-documents, #review-tools { margin-block-start: 4px; }
  .verified-row { padding: 0; }
  .verified-row button { display: grid; gap: 2px; text-align: start; inline-size: 100%; border: 0; background: transparent; color: var(--odos-ink); padding: 8px 2px; }
  .verified-row button:hover .field-title { text-decoration: underline; }
  .verified-row .field-title { font-size: 13px; margin: 0; }
  .verified-value { color: var(--odos-muted); font-size: 13px; }
  .document-choice, .search-label { display: block; margin-block: 4px 8px; }
  .tool-meta { margin-top: 4px; }
  .captcha-alert, .learn-box { padding: 10px; margin-block: 10px; background: #f9f3e8; border-radius: 7px; color: var(--odos-amber); font-size: 13px; }
  .learn-box { background: var(--odos-paper); color: var(--odos-ink); }
  .learn-title { font-weight: 650; }
  .learn-row { display: flex; align-items: center; gap: 8px; padding-top: 8px; }
  .learn-text { flex: 1; min-inline-size: 0; }
  .learn-a, .offer-a { color: var(--odos-muted); }
  .learn-btn { flex: none; padding: 4px 7px; min-height: 28px; border: 1px solid var(--odos-rule); border-radius: 5px; background: white; color: var(--odos-plum); }
  .learn-saved { color: var(--odos-teal); }
  .panel-footer { flex: none; padding: 10px 16px; border-block-start: 1px solid var(--odos-rule); background: var(--odos-paper); }
  .panel-footer:empty { display: none; }
  .panel-footer .primary-btn { width: 100%; min-height: 38px; }
  .page-status-msg { margin-block-end: 7px; max-height: 20vh; overflow: auto; }
  .record-btn { font-weight: 500; }
  .panel-footer .record-btn { display: block; margin-inline: auto; }
  .receipt { display: grid; gap: 10px; justify-items: start; }
  .receipt-actions { display: flex; flex-wrap: wrap; gap: 8px; }
  #receipt-status:empty { display: none; }
  .receipt-check { color: var(--odos-teal); font-size: 22px; }
  .save-offer { display: grid; gap: 8px; padding-block: 10px; font-size: 13px; width: 100%; }
  .save-offer label { display: flex; align-items: start; gap: 8px; }
  .save-offer input { accent-color: var(--odos-plum); }
  @media (max-width: 790px) {
    :host { inset: auto 8px 8px auto !important; max-inline-size: calc(100vw - 16px) !important; }
    .odos-panel { inline-size: min(400px, calc(100vw - 16px)); max-block-size: min(680px, 78dvh); }
    .odos-panel-collapsed { inline-size: max-content; }
    .odos-body { padding: 14px 16px 9px; }
  }
  @media (max-height: 420px) {
    .odos-header { padding-block: 4px; }
    .panel-footer { padding-block: 4px; }
  }
  @media (forced-colors: active) {
    .odos-panel, .icon-btn, progress { border: 1px solid CanvasText; }
    .odos-character { display: none; }
    :focus-visible { outline-color: Highlight; }
  }
`;

import { CircleHelp } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { FormatSelect } from './DisplayFormatControls';
import { ReadingRhythmPreview } from './ReadingRhythmPreview';
import { getDisplayFormat } from './lib/display-formats';
import { COLOR_THEMES, normalizeColorTheme } from './lib/color-theme';
import { READING_SHORTCUTS, readingKeyFromEvent, readingKeyLabel } from './lib/reading-shortcut';
import { BODY_LENGTH_RANGE, DEFAULT_BODY_LENGTH, DEFAULT_WORK_INTERVAL, WORK_INTERVAL_RANGE, normalizeBodyLength, normalizeWorkInterval } from './lib/reading-rhythm';
import type { ReaderSettings } from './types';

interface Props {
  settings: ReaderSettings;
  onChange: (update: Partial<ReaderSettings>) => void;
  onShortcutChange: (update: Partial<Pick<ReaderSettings, 'readingKey' | 'previousReadingKey'>>) => void;
  onColorThemeChange: (theme: ReaderSettings['colorTheme']) => void;
  notify: (message: string) => void;
  onHelp: () => void;
}

const workspaceOptions = [
  { key: 'showChapterTitles', label: '显示原始章节标题', hint: '关闭时，大纲仅显示 section 编号' },
  { key: 'showSidebar', label: '显示资源管理器', hint: '文件列表与章节大纲' },
  { key: 'showOutput', label: '显示输出面板', hint: '本地解析与存储信息' },
] as const;

type Rhythm = Pick<ReaderSettings, 'bodyLength' | 'workInterval'>;

function RhythmControl({ id, label, hint, unit, value, preview, range, normalize, onPreview, onCommit }: {
  id: keyof Rhythm;
  label: string;
  hint: string;
  unit: string;
  value: number;
  preview: number;
  range: { min: number; max: number; step: number };
  normalize: (value: unknown) => number;
  onPreview: (value: number) => void;
  onCommit: () => void;
}) {
  const [input, setInput] = useState(String(value));
  useEffect(() => setInput(String(value)), [value]);
  const parse = (raw: string) => raw.trim() && Number.isFinite(Number(raw)) ? normalize(Number(raw)) : value;
  const commit = (raw: string) => {
    const next = parse(raw);
    setInput(String(next));
    onPreview(next);
    onCommit();
  };
  return <div className="rhythm-control">
    <div className="rhythm-control-heading">
      <label htmlFor={id + '-range'}>{label}</label>
      <span className="rhythm-number-setting">
        <span>约</span>
        <input
          className="text-input rhythm-number"
          type="number"
          inputMode="numeric"
          aria-label={label + '数值'}
          aria-describedby={id + '-hint'}
          {...range}
          value={input}
          onChange={event => { setInput(event.target.value); onPreview(parse(event.target.value)); }}
          onBlur={event => commit(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); commit(event.currentTarget.value); event.currentTarget.blur(); }
          }}
        />
        <span>{unit}</span>
      </span>
    </div>
    <input
      id={id + '-range'}
      className="range-input"
      type="range"
      aria-label={label}
      aria-describedby={id + '-hint'}
      {...range}
      value={preview}
      onChange={event => { setInput(event.target.value); onPreview(Number(event.target.value)); }}
      onPointerUp={event => commit(event.currentTarget.value)}
      onPointerCancel={event => commit(event.currentTarget.value)}
      onKeyUp={event => {
        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) commit(event.currentTarget.value);
      }}
      onBlur={event => commit(event.currentTarget.value)}
    />
    <div className="rhythm-range-labels"><span>{range.min} {unit}</span><span>{range.max} {unit}</span></div>
    <p id={id + '-hint'} className="field-hint">{hint}</p>
  </div>;
}

function ReadingRhythmSettings({ settings, onChange }: Pick<Props, 'settings' | 'onChange'>) {
  const [draft, setDraft] = useState<Rhythm>({ bodyLength: settings.bodyLength, workInterval: settings.workInterval });
  const draftRef = useRef(draft);
  const latest = useRef({ settings, onChange });
  latest.current = { settings, onChange };
  useEffect(() => {
    const next = { bodyLength: settings.bodyLength, workInterval: settings.workInterval };
    draftRef.current = next;
    setDraft(next);
  }, [settings.bodyLength, settings.workInterval]);
  const updateDraft = (update: Partial<Rhythm>) => {
    const next = { ...draftRef.current, ...update };
    draftRef.current = next;
    setDraft(next);
  };
  const commit = () => {
    const { settings: saved, onChange: save } = latest.current;
    const next = draftRef.current;
    if (next.bodyLength !== saved.bodyLength || next.workInterval !== saved.workInterval) save(next);
  };
  // Escape can unmount a focused number input without firing blur. Commit both
  // values together so the reader rechunks and restores its source anchor once.
  useEffect(() => () => {
    const { settings: saved, onChange: save } = latest.current;
    const next = draftRef.current;
    if (next.bodyLength !== saved.bodyLength || next.workInterval !== saved.workInterval) save(next);
  }, []);
  return <div className="settings-section rhythm-settings">
    <h3>正文与穿插</h3>
    <div className="rhythm-grid">
      <div className="rhythm-controls">
        <RhythmControl id="bodyLength" label="每段正文" unit="字" hint="优先按句子断开，长短自然浮动；只分段，不改写原文。" value={settings.bodyLength} preview={draft.bodyLength} range={BODY_LENGTH_RANGE} normalize={normalizeBodyLength} onPreview={bodyLength => updateDraft({ bodyLength })} onCommit={commit} />
        <RhythmControl id="workInterval" label="工作内容间隔" unit="行" hint="相邻正文之间的工作代码行数，保留疏密变化和较长的纯工作区域。" value={settings.workInterval} preview={draft.workInterval} range={WORK_INTERVAL_RANGE} normalize={normalizeWorkInterval} onPreview={workInterval => updateDraft({ workInterval })} onCommit={commit} />
        <p className="field-hint rhythm-apply-hint">拖动时实时预览，松开后应用并保存。原文换行、屏幕自动换行不计入工作行数。</p>
        <button className="button subtle" disabled={draft.bodyLength === DEFAULT_BODY_LENGTH && draft.workInterval === DEFAULT_WORK_INTERVAL} onClick={() => {
          updateDraft({ bodyLength: DEFAULT_BODY_LENGTH, workInterval: DEFAULT_WORK_INTERVAL });
          commit();
        }}>恢复正文长度与间隔默认值</button>
      </div>
      <ReadingRhythmPreview settings={{ ...settings, ...draft }} />
    </div>
  </div>;
}

export function ReaderSettingsPanel({ settings, onChange, onShortcutChange, onColorThemeChange, notify, onHelp }: Props) {
  return (
    <div className="modal-content">
      <div className="settings-section">
        <h3>外观</h3>
        <label className="settings-row">
          <span><strong>颜色主题</strong><small>选择与 Cursor 相同的主题，应用于全部显示格式。</small></span>
          <select
            className="select-input"
            aria-label="颜色主题"
            value={settings.colorTheme}
            onChange={event => onColorThemeChange(normalizeColorTheme(event.target.value))}
          >
            {COLOR_THEMES.map(theme => <option key={theme.id} value={theme.id}>{theme.label}</option>)}
          </select>
        </label>
        <pre className="theme-preview" aria-label="当前主题配色预览"><span className="theme-preview-comment">{'// workspace configuration'}</span>{'\n{ '}
          <span className="theme-preview-property">{'"status"'}</span>{': '}<span className="theme-preview-string">{'"ready"'}</span>{',\n  '}
          <span className="theme-preview-property">{'"timeout"'}</span>{': '}<span className="theme-preview-number">30</span>{' }'}
        </pre>
      </div>
      <div className="settings-section">
        <h3>编辑器</h3>
        <div className="settings-row">
          <span><strong>显示格式</strong><small>{getDisplayFormat(settings.displayFormat).description}。切换时保留阅读位置。</small></span>
          <FormatSelect value={settings.displayFormat} onChange={displayFormat => onChange({ displayFormat })} />
        </div>
        <label className="settings-row">
          <span><strong>隐藏发布信息</strong><small id="hide-metadata-hint">阅读和搜索时跳过作者与发布、更新日期组成的信息块；关闭后显示完整原文。</small></span>
          <input
            type="checkbox"
            className="toggle"
            aria-label="隐藏发布信息"
            aria-describedby="hide-metadata-hint"
            checked={settings.hideMetadata}
            onChange={event => onChange({ hideMetadata: event.target.checked })}
          />
        </label>
        <label className="settings-row">
          <span><strong>文字大小</strong><small>正文与周围工作内容使用相同字号</small></span>
          <span className="font-setting">
            <input
              className="range-input"
              type="range"
              aria-label="文字大小"
              min={13}
              max={22}
              value={settings.fontSize}
              onChange={event => onChange({ fontSize: Number(event.target.value) })}
            />
            <span>{settings.fontSize}px</span>
          </span>
        </label>
        {READING_SHORTCUTS.map(shortcut => (
          <div className="settings-row" key={shortcut.key}>
            <span>
              <strong>{shortcut.label}</strong>
              <small id={shortcut.key + '-hint'}>
                默认 {readingKeyLabel(shortcut.defaultKey)}，将{shortcut.target}正文的第一行贴齐顶部。点击右侧后可改为字母、数字或空格。
              </small>
            </span>
            <span className="shortcut-setting">
              <input
                className="text-input shortcut-input"
                aria-label={shortcut.label}
                aria-describedby={shortcut.key + '-hint'}
                readOnly
                value={readingKeyLabel(settings[shortcut.key])}
                onFocus={event => event.currentTarget.select()}
                onKeyDown={event => {
                  const key = readingKeyFromEvent(event.nativeEvent);
                  if (key === null) return;
                  event.preventDefault();
                  if (key === settings[shortcut.other]) {
                    notify('上下跳转不能使用同一个按键，请换一个。');
                    return;
                  }
                  onShortcutChange({ [shortcut.key]: key });
                }}
              />
              <button
                className="button subtle"
                disabled={settings[shortcut.key] === shortcut.defaultKey}
                onClick={() => {
                  if (shortcut.defaultKey === settings[shortcut.other]) {
                    notify('该默认键已用于另一个方向，请先修改另一个跳转键。');
                    return;
                  }
                  onShortcutChange({ [shortcut.key]: shortcut.defaultKey });
                }}
              >
                恢复 {readingKeyLabel(shortcut.defaultKey)}
              </button>
            </span>
          </div>
        ))}
      </div>
      <ReadingRhythmSettings settings={settings} onChange={onChange} />
      <div className="settings-section">
        <h3>工作区</h3>
        {workspaceOptions.map(option => (
          <label className="settings-row" key={option.key}>
            <span><strong>{option.label}</strong><small>{option.hint}</small></span>
            <input
              type="checkbox"
              className="toggle"
              checked={settings[option.key]}
              onChange={event => onChange({ [option.key]: event.target.checked })}
            />
          </label>
        ))}
      </div>
      <button className="button subtle" onClick={onHelp}>
        <CircleHelp size={15} />查看快捷键与说明
      </button>
    </div>
  );
}

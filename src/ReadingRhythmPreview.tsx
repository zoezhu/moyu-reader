import { useLayoutEffect, useMemo, useRef } from 'react';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { editorTheme } from './editor-theme';
import { buildDocument, chunkBook } from './lib/document';
import { editorLanguage, formatPresentation } from './lib/editor-language';
import { getDisplayFormat } from './lib/display-formats';
import { readingWhitespace } from './lib/reading-whitespace';
import { readingCharacters } from './lib/reading-characters';
import type { Book, ReaderSettings } from './types';

// Fixed original sample text keeps the preview stable and separate from books.
const sampleText = [
  '清晨的河岸还没有热闹起来。林舟推开小店的木门，把昨夜收好的桌椅搬到窗边。第一班渡船从远处驶来，白色的波纹慢慢散开。他泡了一壶茶，等着街角的邮递员送来今天的报纸。风把门口的铃铛吹响了两次，随后又安静下来。',
  '柜台上放着一本旧地图，书页之间夹着一张没有署名的明信片。那是昨天傍晚有人留下的，背面只画了一座桥。林舟认得桥下的石阶，却想不起自己是什么时候去过那里。他沿着纸上的铅笔线看了很久，最后把地图重新摊平。',
  '快到中午的时候，街上来了几个骑车的学生。他们在门前停下来问路，说要寻找城北的一座旧钟楼。林舟给他们倒了水，又在地图上标出两条道路。一条要穿过集市，另一条沿着河走，虽然远一些，沿途却有很好的风景。',
  '学生离开后，小店又恢复了平静。隔壁修伞的老人拎着午饭走进来，把一个小小的铜盒放在桌上。盒子里是几枚生锈的钥匙和一张泛黄的照片。老人说这些东西是在阁楼里找到的，也许能解开明信片上那座桥的来历。',
  '照片上的河面比现在窄，桥边有一排低矮的房子。林舟把照片举到窗前，借着光辨认上面的字。几个人站在石阶上，似乎正在等待什么，其中一人的衣角被风吹得扬了起来。照片背面只有一个日期，其余的墨迹已经模糊。',
  '午后的雨来得很快，先是几滴敲在屋檐上，随后整条街都被细密的水线覆盖。林舟把门边的椅子搬回来，给铜盒盖上干净的布。他忽然想起小时候听过的一个故事，讲的是渡口搬迁之前，有人每天在桥边留下一封信。',
  '等雨停下来，他决定去河边走走。石板路上的积水映着天空，路旁卖花的摊子刚刚收起遮雨布。有人在清扫门前的落叶，也有人把晾衣绳重新拉了起来。林舟没有赶路，只是顺着熟悉的声音，一步一步走向老桥所在的方向。',
  '桥比照片上显得更小。两侧新修的栏杆很整齐，桥下的石阶却仍保留着从前的模样。一个年轻人坐在最低一级台阶上画画，听见脚步声便抬起头来。他告诉林舟，最近常有一位老人来这里，带着一束白花，却从不说话。',
  '林舟从口袋里拿出照片，年轻人看了片刻，指着画面右边的一扇窗。那扇窗现在被一块木板挡住了，但窗框上弯曲的花纹依旧清楚。两个人沿着桥边走过去，在门旁发现了一块小石碑，上面刻着旧渡口的名字。',
  '天色渐晚，河上的灯一盏接一盏亮起来。林舟站在石碑前读了两遍，又把地址记在随身的本子上。他没有急着寻找答案。有些事情需要等合适的人到来，有些线索则需要放回原来的地方，才能看出彼此之间的联系。',
  '回到小店时，邮递员正好骑车经过。他递来一封普通的信，信封上写着店名，却没有写收信人的姓名。林舟道了谢，把它和明信片放在一起。两种笔迹并不相同，但字与字之间的距离很像，仿佛都留着一点说不清的犹豫。',
  '信里提到一棵树和一个早已停用的候船室。写信的人说，如果天气晴朗，可以在星期天早晨沿河向北走。林舟把信读完，放进地图的夹层，随后合上窗。街道另一端传来关门的声音，夜风带着河水的气息慢慢吹过。',
  '星期天很快就到了。太阳还没有越过屋顶，林舟便准备好了水和面包。他给隔壁老人留了张纸条，说自己中午之前会回来。出门时他看见门前的花开了一朵，花瓣上还有露水，于是停下来，把歪向路边的花盆轻轻扶正。',
  '向北的路比记忆中安静。过去的仓库已经改成画室，长满野草的空地上也铺出了新的小径。林舟一边走，一边把地图上的旧名字与眼前的街牌对照起来。他发现许多地方虽然换了用途，门口的台阶却一直没有变。',
  '在一片树影后面，他终于看到了候船室。屋顶的瓦片被修补过，玻璃擦得很干净，门并没有上锁。室内摆着几排木椅，墙上挂着渡口过去的照片。林舟把铜盒放到桌边，安静地坐下来，听见窗外有船桨划过水面的声音。',
  '不久，一位戴灰色帽子的老人推门进来，手里拿着刚买的面包。看见桌上的铜盒，他停住脚步，过了一会儿才露出笑容。两个人没有马上谈起往事，而是先打开窗，让清晨的光照进房间，再慢慢说起那座桥和那些寄出的信。',
].join('\n\n');

const sampleBook: Book = {
  id: 'reading-rhythm-preview', name: '阅读节奏示例', alias: 'sample.json', format: 'txt',
  text: sampleText, chapters: [], importedAt: 0, size: sampleText.length, warnings: [],
};
const PREVIEW_FONT_SIZE = 13;

export function ReadingRhythmPreview({ settings }: { settings: ReaderSettings }) {
  const { bodyLength, workInterval, displayFormat, colorTheme, hideMetadata } = settings;
  const model = useMemo(() => buildDocument(sampleBook, chunkBook(sampleBook, bodyLength, hideMetadata), {
    count: 4, minGapLines: 0, workInterval, format: displayFormat,
  }), [bodyLength, workInterval, displayFormat, hideMetadata]);
  const lengths = model.slots.map(slot => Array.from(sampleText.slice(slot.sourceStart, slot.sourceEnd)).length);
  const gaps = model.slots.slice(1).map((slot, index) => slot.line - (model.slots[index].endLine ?? model.slots[index].line) - 1);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const language = useRef(new Compartment());
  const presentation = useRef(new Compartment());
  const theme = useRef(new Compartment());
  const measureKey = useRef({});
  const alignmentFrame = useRef(0);
  const pendingAlignment = useRef<{ model: typeof model; position: number; attempts: number } | null>(null);
  const current = useRef({ model, colorTheme });
  current.current = { model, colorTheme };

  const alignPreview = (editor: EditorView) => {
    const pending = pendingAlignment.current;
    if (!pending || view.current !== editor || current.current.model !== pending.model) return;
    editor.requestMeasure({
      key: measureKey.current,
      read: () => {
        if (pendingAlignment.current !== pending || view.current !== editor
          || current.current.model !== pending.model || !editor.inView) return null;
        const position = pending.position;
        // A slot can start at a hidden CSV quote or a whitespace widget. The
        // first readable glyph is the same anchor used by Z/E in the reader.
        const coordinates = editor.coordsForChar(position);
        const top = coordinates
          ? editor.scrollDOM.scrollTop + (coordinates.top - editor.scrollDOM.getBoundingClientRect().top) / editor.scaleY - 38
          : editor.lineBlockAt(position).top + editor.documentPadding.top - 38;
        return { top: Math.max(0, top), measured: coordinates !== null };
      },
      write: result => {
        if (!result || pendingAlignment.current !== pending || view.current !== editor
          || current.current.model !== pending.model) return;
        const moved = Math.abs(editor.scrollDOM.scrollTop - result.top) > 1;
        editor.scrollDOM.scrollTop = result.top;
        pending.attempts++;
        // Offscreen blocks may initially have estimated heights. Once visible,
        // let the next frame finish rendering before settling the first sample.
        if (result.measured && !moved && pending.attempts > 1) pendingAlignment.current = null;
        else if (pending.attempts < 4) {
          cancelAnimationFrame(alignmentFrame.current);
          alignmentFrame.current = requestAnimationFrame(() => alignPreview(editor));
        }
      },
    });
  };

  useLayoutEffect(() => {
    if (!host.current) return;
    const initial = current.current;
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: initial.model.text,
        extensions: [
          lineNumbers(), EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.lineWrapping,
          EditorState.lineSeparator.of('\n'),
          language.current.of(editorLanguage(initial.model.format)),
          presentation.current.of([readingWhitespace(initial.model), formatPresentation(initial.model)]),
          theme.current.of(editorTheme(PREVIEW_FONT_SIZE, initial.colorTheme)),
          Prec.high(EditorView.contentAttributes.of({ 'aria-label': '阅读节奏预览', tabindex: '0' })),
          EditorView.updateListener.of(update => {
            if (pendingAlignment.current && update.view.inView && (update.viewportChanged || update.geometryChanged)) alignPreview(update.view);
          }),
        ],
      }),
    });
    view.current = editor;
    const visibility = new IntersectionObserver(entries => {
      if (pendingAlignment.current && entries.some(entry => entry.isIntersecting)) alignPreview(editor);
    });
    visibility.observe(host.current);
    const cancelAlignment = () => {
      pendingAlignment.current = null;
      cancelAnimationFrame(alignmentFrame.current);
    };
    const interactions = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const event of interactions) editor.scrollDOM.addEventListener(event, cancelAlignment, { passive: true });
    return () => {
      cancelAlignment();
      visibility.disconnect();
      for (const event of interactions) editor.scrollDOM.removeEventListener(event, cancelAlignment);
      editor.destroy();
      view.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor) return;
    cancelAnimationFrame(alignmentFrame.current);
    const first = model.slots[0];
    const position = first
      ? readingCharacters(model.text.slice(first.from, first.to), first.from, first.sourceStart, first.encoding)[0]?.position ?? first.from
      : 0;
    pendingAlignment.current = { model, position, attempts: 0 };
    editor.dispatch({
      changes: { from: 0, to: editor.state.doc.length, insert: model.text },
      effects: [
        language.current.reconfigure(editorLanguage(model.format)),
        presentation.current.reconfigure([readingWhitespace(model), formatPresentation(model)]),
      ],
    });
    // Keep the request pending while this section is clipped by the dialog.
    // Only the miniature editor scrolls; the settings scroll parent stays put.
    alignPreview(editor);
  }, [model]);

  useLayoutEffect(() => {
    view.current?.dispatch({ effects: theme.current.reconfigure(editorTheme(PREVIEW_FONT_SIZE, colorTheme)) });
  }, [colorTheme]);

  return <div className="rhythm-preview">
    <div className="rhythm-preview-heading"><strong>实时预览</strong><span>{getDisplayFormat(displayFormat).label}</span></div>
    <div className="rhythm-preview-stats" aria-live="polite" aria-atomic="true">
      <span>正文 {lengths.join(' / ')} 字</span>
      <span>间隔 {gaps.join(' / ')} 行</span>
    </div>
    <div ref={host} className="rhythm-preview-editor" />
    <p className="field-hint">固定示例，可滚动查看。字数含标点；分段与穿插使用实际规则，换行随预览宽度变化。</p>
  </div>;
}

import { h, type VNode } from 'snabbdom';
import type { ChildNode, Node, PgnNodeData } from 'chessops/pgn';
import { pgnEvaluationSymbol, pgnNagSymbol, type PgnEditor, type PgnPath } from '../domain/pgn-editor';
import { isPencilComment, isStudyComment } from '../domain/study-pgn';
import { EVAL_SYMBOLS, type EvalSymbol } from '../domain/types';
import { msg } from '../i18n/index';

interface MoveRow {
  absolutePly: number;
  move: VNode;
  details: VNode[];
}

export function renderMoveNumber(number: number, goToStart?: () => void): VNode {
  if (!goToStart) return h('span.gs-move-number', String(number));
  return h('button.gs-move-number.gs-start-number', {
    attrs: { type: 'button', 'aria-label': msg.board.startFromMove(number) },
    on: { click: goToStart },
  }, String(number));
}

export function renderEvaluationSelect(
  value: EvalSymbol | undefined,
  label: string,
  change: (value: EvalSymbol | undefined) => void,
  keydown?: (event: KeyboardEvent) => void,
  symbols: readonly EvalSymbol[] = EVAL_SYMBOLS.map(({ symbol }) => symbol),
): VNode {
  // A saved symbol that is no longer offered stays visible, so opening a chapter never drops it silently.
  const offered = EVAL_SYMBOLS.filter(({ symbol }) => symbols.includes(symbol) || symbol === value);
  return h('select.gs-inline-evaluation', {
    class: { 'gs-evaluation-placeholder': !value },
    attrs: { 'aria-label': label },
    on: {
      change: (event: Event) => {
        const selected = (event.target as HTMLSelectElement).value;
        const option = EVAL_SYMBOLS.find(({ symbol }) => symbol === selected);
        if (option || selected === '') change(option?.symbol);
      },
      ...(keydown ? { keydown } : {}),
    },
  }, [
    h('option', { attrs: { value: '' }, props: { selected: !value } }, msg.moves.evaluate),
    ...offered.map(({ symbol, label }) => h('option', {
      attrs: { value: symbol },
      props: { selected: symbol === value },
    }, `${symbol} ${label}`)),
  ]);
}

export function renderPgnRows(
  editor: PgnEditor,
  select: (path: PgnPath) => void,
  openOptions: (path: PgnPath, event: MouseEvent | KeyboardEvent) => void,
  { renderPencil, evaluateVariation, notesAt }: {
    notesAt?: (ply: number) => string[];
    renderPencil?: (path: PgnPath, current: boolean) => VNode | undefined;
    evaluateVariation?: (path: PgnPath, value: EvalSymbol | undefined) => void;
  } = {},
): VNode[] {
  const currentPath = editor.path.join('.');
  const absolutePly = (path: PgnPath) => editor.startingPly + path.length - 1;
  const moveNumber = (ply: number) => Math.floor(ply / 2) + 1;

  function comments(texts?: string[]): VNode[] {
    return (texts ?? []).filter((text) => !isStudyComment(text) && !isPencilComment(text) && text.trim()).map((text) =>
      h('span.gs-pgn-comment', text.trim()),
    );
  }

  function studyNotes(ply: number, native?: string[]): VNode[] {
    return (notesAt?.(ply) ?? []).filter((note) => !native?.includes(note))
      .map((note) => h('span.gs-pgn-comment.gs-study-note', note));
  }

  function moveButton(node: ChildNode<PgnNodeData>, path: PgnPath, variation = false, first = false): VNode {
    const key = path.join('.');
    const current = key === currentPath;
    const ply = absolutePly(path);
    const black = ply % 2 === 1;
    const canEvaluate = variation && !node.children.length && evaluateVariation;
    const nags = canEvaluate ? node.data.nags?.filter((nag) => !pgnEvaluationSymbol(nag)) : node.data.nags;
    const move = h(variation ? 'button.gs-inline-moves.gs-pgn-move' : 'button.gs-game-move.gs-pgn-move', {
      key,
      class: { current, 'gs-variation-cursor': current && variation },
      attrs: { type: 'button', 'aria-current': current ? 'step' : false, 'aria-keyshortcuts': 'Shift+F10' },
      on: {
        click: () => select(path),
        contextmenu: (event: MouseEvent) => openOptions(path, event),
        keydown: (event: KeyboardEvent) => {
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openOptions(path, event);
        },
      },
    }, [
      variation && (first || !black) ? h('strong.gs-variation-number', `${moveNumber(ply)}${black ? '...' : '.'} `) : null,
      h('span.gs-figurine-notation', node.data.san),
      nags?.length ? h('span.gs-pgn-nag', nags.map(pgnNagSymbol).join(' ')) : null,
    ]);
    if (canEvaluate) {
      const value = node.data.nags?.map(pgnEvaluationSymbol).find(Boolean);
      return h('span.gs-sorcerer-variant-move', { key }, [
        move, renderEvaluationSelect(value, msg.moves.subvariationEvaluation, (symbol) => canEvaluate(path, symbol)),
      ]);
    }
    const pencil = variation ? undefined : renderPencil?.(path, current);
    return pencil ? h('div.gs-sorcerer-move', { class: { current }, key }, [move, pencil]) : move;
  }

  function alternatives(parent: Node<PgnNodeData>, path: PgnPath, nested = false): VNode[] {
    return parent.children.slice(1).map((child, index) => variation(child, [...path, index + 1], nested));
  }

  function variation(start: ChildNode<PgnNodeData>, path: PgnPath, nested: boolean): VNode {
    const contents: (VNode | string)[] = nested ? ['('] : [];
    let node = start;
    let cursor = path;
    let siblings: VNode[] = [];
    while (true) {
      const first = cursor === path;
      if (!first) contents.push(' ');
      contents.push(...comments(node.data.startingComments), moveButton(node, cursor, true, first),
        ...comments(node.data.comments), ...siblings);
      const reply = node.children[0];
      if (!reply) break;
      siblings = alternatives(node, cursor, true);
      cursor = [...cursor, 0];
      node = reply;
    }
    if (nested) contents.push(')');
    return h(nested ? 'span.gs-inline-variation.nested' : 'div.gs-inline-variation',
      { key: path.join('.') }, [h('span.gs-inline-sequence', contents)]);
  }

  const moves: MoveRow[] = [];
  let parent = editor.game.moves;
  let path: PgnPath = [];
  for (const node of editor.game.moves.mainlineNodes()) {
    const next = [...path, 0];
    moves.push({
      absolutePly: absolutePly(next),
      move: moveButton(node, next),
      details: [...comments(node.data.startingComments), ...comments(node.data.comments), ...studyNotes(next.length, node.data.comments), ...alternatives(parent, path)],
    });
    parent = node;
    path = next;
  }

  const rows = [...comments(editor.game.comments), ...studyNotes(0, editor.game.comments)];
  const goToStart = () => select([]);
  if (!moves.length) {
    rows.unshift(h('div.gs-game-move-row', { key: `move-${editor.startingPly}` }, [
      renderMoveNumber(moveNumber(editor.startingPly), goToStart),
    ]));
  }

  const placeholder = () => h('span.gs-move-placeholder', '…');
  for (let index = 0; index < moves.length; index++) {
    const first = moves[index];
    const black = first.absolutePly % 2 === 1;
    const reply = !black && !first.details.length ? moves[index + 1] : undefined;
    rows.push(h('div.gs-game-move-row', { key: `move-${first.absolutePly}` }, [
      renderMoveNumber(moveNumber(first.absolutePly), index === 0 ? goToStart : undefined),
      black ? placeholder() : first.move,
      black ? first.move : reply?.move ?? placeholder(),
    ]), ...first.details);
    if (reply) {
      rows.push(...reply.details);
      index++;
    }
  }
  if (editor.finalComment.trim()) rows.push(h('span.gs-pgn-comment', editor.finalComment));
  return rows;
}

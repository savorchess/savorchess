import { normalizeMove } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { ChildNode, makePgn, parsePgn, startingPosition, type Game, type Node, type PgnNodeData } from 'chessops/pgn';
import { makeSan, parseSan } from 'chessops/san';
import type { Move, Role } from 'chessops/types';
import { makeUci, parseSquare } from 'chessops/util';
import { finalCommentOwner, finalNote, isPencilComment, isStudyComment, nativeComment, PENCIL_TAGS, replaceNativeComment, withFinalNote, type PencilMark } from './study-pgn';
import type { EvalSymbol } from './types';
import { evaluationCodes, evaluationNags } from './pgn-symbols';
export { pgnEvaluationSymbol, pgnNagSymbol } from './pgn-symbols';

export type PgnPath = readonly number[];
export type MoveDirection = 'start' | 'previous' | 'next' | 'end';

const promotionRoles: Role[] = ['queen', 'rook', 'bishop', 'knight', 'king'];

export class PgnEditor {
  readonly game: Game<PgnNodeData>;
  finalComment: string;
  private readonly start;
  private position;
  private cursor: PgnPath = [];
  private continuation: PgnPath = [];
  private lastMove?: string;

  constructor(pgn: string) {
    this.game = parsePgn(pgn)[0];
    this.start = startingPosition(this.game.headers).unwrap();
    this.position = this.start.clone();
    const owner = finalCommentOwner(this.game);
    this.finalComment = finalNote(owner.comments);
    owner.comments = withFinalNote(owner.comments, '');
  }

  get path(): PgnPath { return this.cursor; }
  get fen(): string { return makeFen(this.position.toSetup()); }
  get uci(): string | undefined { return this.lastMove; }
  get startingPly(): number { return (this.start.fullmoves - 1) * 2 + (this.start.turn === 'black' ? 1 : 0); }
  get initialComment(): string { return nativeComment(this.game.comments); }
  set initialComment(text: string) {
    if (nativeComment(this.game.comments) !== text.trim()) replaceNativeComment(this.game, 'comments', text);
  }

  get mainlinePly(): number {
    const firstVariation = this.cursor.findIndex((index) => index !== 0);
    return firstVariation === -1 ? this.cursor.length : firstVariation;
  }

  private nodeAt(path: PgnPath): Node<PgnNodeData> | undefined {
    let node: Node<PgnNodeData> | undefined = this.game.moves;
    for (const index of path) node = node?.children[index];
    return node;
  }

  removeStudyComments(): void {
    this.game.comments = this.game.comments?.filter((text) => !isStudyComment(text));
    const pending = [...this.game.moves.children];
    while (pending.length) {
      const node = pending.pop()!;
      node.data.comments = node.data.comments?.filter((text) => !isStudyComment(text));
      node.data.startingComments = node.data.startingComments?.filter((text) => !isStudyComment(text));
      pending.push(...node.children);
    }
  }

  pencilMark(path: PgnPath): PencilMark | undefined {
    const node = this.nodeAt(path);
    if (!(node instanceof ChildNode)) return;
    const tag = node.data.comments?.find(isPencilComment)?.trim();
    if (tag) return tag === PENCIL_TAGS.red ? 'red' : 'green';
  }

  setPencilMark(path: PgnPath, mark?: PencilMark): void {
    const node = this.nodeAt(path);
    if (!(node instanceof ChildNode)) return;
    const comments = (node.data.comments ?? []).filter((text: string) => !isPencilComment(text));
    node.data.comments = mark ? [...comments, PENCIL_TAGS[mark]] : comments;
  }

  selectFirstPencil(): void {
    const pending: { parent: Node<PgnNodeData>; path: PgnPath }[] = [{ parent: this.game.moves, path: [] }];
    while (pending.length) {
      const { parent, path } = pending.pop()!;
      if (parent instanceof ChildNode && parent.data.comments?.some(isPencilComment) && this.select(path)) return;
      for (let index = parent.children.length - 1; index >= 0; index--) {
        pending.push({ parent: parent.children[index], path: [...path, index] });
      }
    }
  }

  get canCommentBefore(): boolean {
    const node = this.nodeAt(this.path);
    return node instanceof ChildNode && Boolean(node.data.startingComments?.length || (this.path.at(-1) ?? 0) > 0);
  }

  comment(before = false): string {
    const node = this.nodeAt(this.path);
    const comments = node instanceof ChildNode
      ? before ? node.data.startingComments : node.data.comments
      : this.game.comments;
    return nativeComment(comments);
  }

  setComment(text: string, before = false): void {
    const node = this.nodeAt(this.path);
    const owner = node instanceof ChildNode ? node.data : this.game;
    const key = before && node instanceof ChildNode ? 'startingComments' : 'comments';
    replaceNativeComment(owner, key, text);
  }

  select(path: PgnPath): boolean {
    if (!this.setPosition(path)) return false;
    this.continuation = path;
    return true;
  }

  private setPosition(path: PgnPath): boolean {
    const position = this.start.clone();
    let node = this.game.moves;
    let lastMove: string | undefined;
    for (const index of path) {
      const child = node.children[index];
      const move = child && parseSan(position, child.data.san);
      if (!move) return false;
      lastMove = makeUci(move);
      position.play(move);
      node = child;
    }
    this.cursor = path;
    this.position = position;
    this.lastMove = lastMove;
    return true;
  }

  navigate(direction: MoveDirection): void {
    switch (direction) {
      case 'start': this.setPosition([]); break;
      case 'previous': this.setPosition(this.path.slice(0, -1)); break;
      case 'next': this.setPosition([...this.path, this.continuation[this.path.length] ?? 0]); break;
      case 'end': {
        const path = this.path.length < this.continuation.length ? [...this.continuation] : [...this.path];
        let node = this.nodeAt(path);
        while (node?.children.length) {
          path.push(0);
          node = node.children[0];
        }
        this.setPosition(path);
        break;
      }
    }
  }

  movesBetween(origin: string, destination: string): Move[] {
    const from = parseSquare(origin);
    const to = parseSquare(destination);
    if (from === undefined || to === undefined) return [];
    const move = { from, to };
    const promotes = this.position.board.pawn.has(from) && (to < 8 || to >= 56);
    const candidates = promotes ? promotionRoles.map((promotion) => ({ ...move, promotion })) : [move];
    return candidates.filter((candidate) => this.position.isLegal(candidate))
      .map((candidate) => normalizeMove(this.position, candidate));
  }

  /** The legal move written as `san` in the current position, if there is one. */
  moveFromSan(san: string): Move | undefined {
    return parseSan(this.position, san);
  }

  play(move: Move): boolean {
    const node = this.nodeAt(this.path);
    if (!node || !this.position.isLegal(move)) return false;
    const uci = makeUci(move);
    const existing = node.children.findIndex(({ data }) => {
      const candidate = parseSan(this.position, data.san);
      return candidate && makeUci(candidate) === uci;
    });
    if (existing >= 0) {
      const path = [...this.path, existing];
      if (this.continuation[this.path.length] === existing) this.setPosition(path);
      else this.select(path);
      return false;
    }
    const san = makeSan(this.position, move);
    node.children.push(new ChildNode({ san }));
    this.select([...this.path, node.children.length - 1]);
    return true;
  }

  evaluate(path: PgnPath, symbol?: EvalSymbol): boolean {
    const node = this.nodeAt(path);
    if (!(node instanceof ChildNode)) return false;
    const nags = (node.data.nags ?? []).filter((code: number) => Number.isInteger(code) && !evaluationCodes.has(code));
    if (symbol !== undefined) {
      const code = evaluationNags[symbol];
      if (!Number.isInteger(code)) return false;
      const playedByBlack = (this.startingPly + path.length - 1) % 2 === 1;
      nags.push(symbol === '⇄' && playedByBlack ? 133 : code);
    }
    node.data.nags = nags.length ? nags : undefined;
    return true;
  }

  remove(path: PgnPath): boolean {
    const index = path.at(-1);
    const parentPath = path.slice(0, -1);
    const parent = this.nodeAt(parentPath);
    if (index === undefined || !parent?.children[index]) return false;
    parent.children.splice(index, 1);
    const promoted = parent.children[0];
    if (index === 0 && promoted?.data.startingComments) {
      // PGN allows a starting comment on this move only inside variation parentheses.
      promoted.data.comments = [...promoted.data.startingComments, ...(promoted.data.comments ?? [])];
      promoted.data.startingComments = undefined;
    }
    // An imported PGN may have an unreadable move in the removed continuation.
    if (!this.select(parentPath)) this.select([]);
    return true;
  }

  toPgn(): string {
    if (!this.finalComment.trim()) return makePgn(this.game);
    const owner = finalCommentOwner(this.game);
    const comments = owner.comments;
    owner.comments = withFinalNote(comments, this.finalComment);
    try {
      return makePgn(this.game);
    } finally {
      owner.comments = comments;
    }
  }
}

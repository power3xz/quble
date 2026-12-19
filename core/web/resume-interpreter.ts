// resume 해석기 - SSR이 그린 DOM에 바이트코드의 구멍(값 텍스트, 동적 속성, 이벤트, 블록)만 연결한다.
//
// 노드를 새로 만들지 않는다. 바이트코드가 요구하는 순서로 SSR DOM의 노드를 앞순회로 꺼내 쓰고, 안에 구멍이
// 없는 정적 서브트리(static-spans.ts)는 요소 하나만 받고 자손을 방문하지 않는다. 첫 그리기만 이 해석기가
// 한다. 그 뒤의 lazy build(꺼진 @if 가지가 켜질 때)와 @for grow는 vm.ts의 VM이 한다 -
// 바인딩과 이벤트 위임도 그 인스턴스의 것을 불러, 이 해석기가 건 것과 이후 건 것이 한 곳에 모인다.

import { NO_EDGE_START } from "./block.ts";
import { SVG_TAGS, TAGS } from "./dom-tables.ts";
import {
  OP_ATTR_G,
  OP_ATTR_G_EXPR,
  OP_ATTR_G_VAR,
  OP_ATTR_L,
  OP_ATTR_L_EXPR,
  OP_ATTR_L_VAR,
  OP_BIND_EVENT,
  OP_ELEM_CLOSE_OPEN,
  OP_ELEM_END,
  OP_ELEM_OPEN,
  OP_ELEM_OPEN_SVG,
  OP_ENTER_CONTEXT,
  OP_EXIT_CONTEXT,
  OP_FILL_SLOT_PLACEHOLDER,
  OP_FOR_ARRAY_VAR,
  OP_FOR_COUNT_EXPR,
  OP_FOR_COUNT_VAR,
  OP_FOR_RAW,
  OP_HALT,
  OP_IF,
  OP_IF_EXPR,
  OP_LOAD_RES,
  OP_PUSH_ARG_LIT,
  OP_PUSH_EXPR,
  OP_PUSH_FIELD,
  OP_PUSH_PATH_INDEX_SEGMENT,
  OP_PUSH_PATH_SEGMENT,
  OP_PUSH_SLOT_PLACEHOLDER_CONTENT,
  OP_PUSH_THROUGH,
  OP_RENDER,
  OP_TEXT,
  OP_TEXT_EXPR,
  OP_TEXT_VAR,
  operandLen,
} from "./opcodes.ts";
import { CONST, RAW, STORE, scopeWithIteration, slotKind, slotRef, type TScope } from "./scope.ts";
import { NO_PARENT_SCOPE_UID } from "./scope-uid.ts";
import { staticElementEnds } from "./static-spans.ts";
import { nodesOf, snapshotStacks, type TSlotPlaceholderContent, type TWalkStacks, type VM } from "./vm.ts";

// SSR이 텍스트 경계를 주석으로 남긴다(crates/renderer).
//   <!---->          이웃한 두 텍스트 노드 사이의 경계 - 지운다
//   <!--qb:empty-->  값이 빈 텍스트 노드 자리 - 빈 텍스트 노드로 바꾼다(resume이 새로 만드는 유일한 노드)
const TEXT_BOUNDARY_MARK = "";
const EMPTY_TEXT_MARK = "qb:empty";
const BLOCK_ANCHOR_PREFIX = "qb:block#";

// SSR 페이지가 head에 이미 넣은 리소스 - <link href>, 또는 인라인한 <style data-qb-href>. 속성은 상대 경로일
// 수 있어 둘 다 문서 주소 기준으로 푼 값끼리 비교한다. about:blank 문서처럼 풀 기준이 없으면 문자열 그대로 비교한다.
const resolveHref = (href: string): string => {
  try {
    return new URL(href, document.baseURI).href;
  } catch {
    return href;
  }
};

const inHead = (url: string): boolean => {
  const resolved = resolveHref(url);
  return [...document.head.querySelectorAll("link, style[data-qb-href]")].some(
    (el) => resolveHref(el.getAttribute("href") ?? el.getAttribute("data-qb-href") ?? "") === resolved,
  );
};

export class ResumeInterpreter {
  code: Uint8Array;
  staticEnds: Map<number, number>;

  // 다음에 내줄 SSR 노드. 다 내줬으면 null.
  upcoming: Node | null;
  // 안으로 들어간 요소들의 다음 형제. 내준 노드를 가지가 옮길 수 있어(nextSibling이 사라진다) 내주기 전에 잡아
  // 둔다. 자식(firstChild)은 노드를 옮겨도 그대로다.
  after: (Node | null)[] = [];

  constructor(code: Uint8Array, root: Node) {
    this.code = code;
    this.staticEnds = staticElementEnds(code, 0, code.length);
    this.upcoming = root.firstChild;
  }

  // ── SSR 노드 꺼내기 ───────────────────────────────────────────────

  // 앞순회로 한 노드를 내준다. descend가 false면 자손을 방문하지 않고 다음 형제로 간다(정적 서브트리).
  next = (descend = true): Node => {
    const node = this.upcoming;
    if (node === null) {
      throw new Error("resume: SSR 노드가 모자란다");
    }
    const sibling = node.nextSibling;
    if (descend && node.firstChild !== null) {
      this.after.push(sibling);
      this.upcoming = node.firstChild;
    } else {
      this.upcoming = sibling ?? this.climb();
    }
    return node;
  };

  // 조상들의 다음 형제 중 가장 안쪽의 null이 아닌 것. 없으면 순회 끝이다.
  climb = (): Node | null => {
    while (this.after.length > 0) {
      const sibling = this.after.pop() as Node | null;
      if (sibling !== null) {
        return sibling;
      }
    }
    return null;
  };

  mismatch = (want: string, got: Node): Error =>
    new Error(`resume: ${want}를 기대했는데 ${got.nodeName}(${got.textContent?.slice(0, 20) ?? ""})를 만났다`);

  element = (tag: string, descend = true): HTMLElement => {
    const node = this.next(descend);
    if (node.nodeType === node.ELEMENT_NODE && (node as Element).localName === tag) {
      return node as HTMLElement;
    }
    throw this.mismatch(`<${tag}>`, node);
  };

  text = (): Text => {
    for (;;) {
      const node = this.next();
      if (node.nodeType === node.TEXT_NODE) {
        return node as Text;
      }
      if (node.nodeType === node.COMMENT_NODE && (node as Comment).data === TEXT_BOUNDARY_MARK) {
        (node as Comment).remove();
        continue;
      }
      if (node.nodeType === node.COMMENT_NODE && (node as Comment).data === EMPTY_TEXT_MARK) {
        const empty = document.createTextNode("");
        (node as Comment).replaceWith(empty);
        return empty;
      }
      throw this.mismatch("텍스트", node);
    }
  };

  anchor = (): Comment => {
    const node = this.next();
    if (node.nodeType === node.COMMENT_NODE && (node as Comment).data.startsWith(BLOCK_ANCHOR_PREFIX)) {
      return node as Comment;
    }
    throw this.mismatch("블록 앵커", node);
  };

  // 다 꺼냈는지 - 남았으면 SSR과 런타임이 다른 것을 그렸다.
  finish = (): void => {
    const left = this.upcoming ?? this.climb();
    if (left !== null) {
      throw new Error(`resume: 짚지 않은 SSR 노드가 남았다(${left.nodeName})`);
    }
  };

  // LOAD_RES. SSR 페이지가 head에 이미 넣었으면 <link>를 또 넣지 않는다.
  loadResource = (vm: VM, resId: number) => {
    const url = vm.resources[resId];
    if (url && !vm.loadedHrefs.has(url)) {
      vm.loadedHrefs.add(url);
      if (inHead(url)) {
        return;
      }
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = url;
      document.head.appendChild(link);
    }
  };

  // ── 바이트코드 해석 ───────────────────────────────────────────────

  // startPc~endPc를 SSR 노드에 연결하고, 이 범위의 최상위 노드(앵커 포함)를 낸다. 최상위 노드는 가지가
  // branch.nodes로 들고 있다가 떼고 붙인다. 요소 안의 노드는 제자리에 있어 따로 모으지 않는다.
  interpret = (
    vm: VM,
    argumentSourcePairs: TScope,
    compId: number,
    startPc: number,
    endPc: number,
    startBranchBlockNode: number,
    pathPrefix: string,
    loopIndexBase: number,
    walkStacks: TWalkStacks,
    slotPlaceholderContents: (TSlotPlaceholderContent | undefined)[] = [],
  ): ChildNode[] => {
    const code = this.code;
    const tops: ChildNode[] = [];
    let depth = 0; // 열린 요소 수. 0이면 지금 꺼내는 노드가 최상위다.
    let pending: HTMLElement | null = null;
    let args = [];
    let segment: string | null = null; // 다음 RENDER/BIND_EVENT가 소비할 경로 세그먼트
    let pendingSlotPlaceholderContents: (TSlotPlaceholderContent | undefined)[] = [];
    let pc = startPc;

    const u16at = () => {
      const v = code[pc] | (code[pc + 1] << 8);
      pc += 2;
      return v;
    };
    const u8at = () => code[pc++];
    const addTop = (node: ChildNode) => {
      if (depth === 0) {
        tops.push(node);
      }
    };
    const addTops = (nodes: ChildNode[]) => {
      if (depth === 0) {
        for (const node of nodes) {
          tops.push(node);
        }
      }
    };
    const topsIfTop = () => (depth === 0 ? tops : null);

    while (pc < endPc) {
      const op = code[pc++];
      switch (op) {
        case OP_HALT: {
          pc = endPc;
          break;
        }
        case OP_LOAD_RES: {
          this.loadResource(vm, u16at());
          break;
        }
        case OP_ELEM_OPEN:
        case OP_ELEM_OPEN_SVG: {
          const openPc = pc - 1;
          const tag = (op === OP_ELEM_OPEN ? TAGS : SVG_TAGS)[u16at()];
          const staticEnd = this.staticEnds.get(openPc);
          if (staticEnd !== undefined) {
            // 구멍이 없는 서브트리 - 요소 하나만 받고 속성, 자식, 닫는 op를 모두 건너뛴다.
            addTop(this.element(tag, false));
            pc = staticEnd;
          } else {
            pending = this.element(tag);
          }
          break;
        }
        case OP_ATTR_G:
        case OP_ATTR_L: {
          pc += operandLen(op); // 정적 속성은 SSR HTML에 이미 있다
          break;
        }
        case OP_ATTR_G_VAR:
        case OP_ATTR_L_VAR:
        case OP_ATTR_G_EXPR:
        case OP_ATTR_L_EXPR: {
          vm.bindValueSlot(
            op,
            pc,
            pending as HTMLElement,
            compId,
            argumentSourcePairs,
            startBranchBlockNode,
            walkStacks,
            loopIndexBase,
          );
          pc += operandLen(op);
          break;
        }
        case OP_BIND_EVENT: {
          const domEventIndex = u16at();
          const eventIndex = u16at();
          vm.bindEvent(
            pending as HTMLElement,
            domEventIndex,
            eventIndex,
            segment,
            compId,
            pathPrefix,
            argumentSourcePairs,
            walkStacks,
          );
          segment = null;
          break;
        }
        case OP_ELEM_CLOSE_OPEN: {
          addTop(pending as HTMLElement);
          depth += 1;
          pending = null;
          break;
        }
        case OP_TEXT: {
          pc += operandLen(op); // 정적 텍스트는 SSR HTML에 이미 있다
          addTop(this.text());
          break;
        }
        case OP_TEXT_VAR:
        case OP_TEXT_EXPR: {
          const node = this.text();
          vm.bindValueSlot(op, pc, node, compId, argumentSourcePairs, startBranchBlockNode, walkStacks, loopIndexBase);
          pc += operandLen(op);
          addTop(node);
          break;
        }
        case OP_ELEM_END: {
          depth -= 1;
          break;
        }
        case OP_PUSH_THROUGH: {
          const scopeIndex = u8at();
          args.push(slotKind(argumentSourcePairs, scopeIndex), slotRef(argumentSourcePairs, scopeIndex));
          break;
        }
        case OP_PUSH_FIELD: {
          const scopeIndex = u8at();
          const offset = u8at();
          args.push(slotKind(argumentSourcePairs, scopeIndex), slotRef(argumentSourcePairs, scopeIndex) + offset);
          break;
        }
        case OP_PUSH_ARG_LIT: {
          args.push(CONST, u16at());
          break;
        }
        case OP_PUSH_EXPR: {
          const { exprInstanceIndex, value } = vm.addExprInstance(
            vm.globalExprIndexOf(compId, u8at()),
            argumentSourcePairs,
            startBranchBlockNode,
            walkStacks,
            loopIndexBase,
          );
          args.push(STORE, vm.allocResultLeaf(exprInstanceIndex, value));
          break;
        }
        case OP_PUSH_PATH_SEGMENT: {
          segment = vm.module.constpool[u16at()] as string;
          break;
        }
        case OP_PUSH_PATH_INDEX_SEGMENT: {
          const token = `[$${loopIndexBase + u16at()}]`;
          segment = (segment ?? "") + token;
          break;
        }
        case OP_ENTER_CONTEXT: {
          const contextIndex = u16at();
          const contextDef = vm.componentContexts(compId)[contextIndex];
          const name = vm.module.constpool[contextDef.nameConstIndex as number] as string;
          if (walkStacks.activeContexts.some((active) => active.name === name)) {
            console.warn(`quble: 컨텍스트 '${name}'가 중복 활성화됐습니다(안쪽이 우선).`);
          }
          walkStacks.activeContexts.push({ name, compId, contextIndex, scope: argumentSourcePairs, fields: null });
          break;
        }
        case OP_EXIT_CONTEXT: {
          walkStacks.activeContexts.pop();
          break;
        }
        case OP_PUSH_SLOT_PLACEHOLDER_CONTENT: {
          const slotPlaceholderIndex = u16at();
          const contentStart = pc;
          const contentEndPc = vm.cachedSlotContentEnd(contentStart);
          pendingSlotPlaceholderContents[slotPlaceholderIndex] = {
            startPc: contentStart,
            endPc: contentEndPc,
            argumentSourcePairs,
            compId,
            pathPrefix,
            loopIndexBase,
            walkStacks: snapshotStacks(walkStacks),
            branchBlockNode: startBranchBlockNode,
          };
          pc = contentEndPc + 1;
          break;
        }
        case OP_FILL_SLOT_PLACEHOLDER: {
          const content = slotPlaceholderContents[u16at()];
          if (content === undefined) {
            break;
          }
          addTops(
            this.interpret(
              vm,
              content.argumentSourcePairs,
              content.compId,
              content.startPc,
              content.endPc,
              content.branchBlockNode,
              content.pathPrefix,
              content.loopIndexBase,
              content.walkStacks,
            ),
          );
          break;
        }
        case OP_RENDER: {
          const childCompId = u16at();
          const childArgumentSourcePairs = args;
          args = [];
          const childSlotPlaceholderContents = pendingSlotPlaceholderContents;
          pendingSlotPlaceholderContents = [];
          const childPrefix = pathPrefix ? `${pathPrefix}.${segment}` : segment;
          segment = null;
          const childDef = vm.module.defs[childCompId];
          // SSR이 그린 lazy 컴포넌트의 청크는 resume 전에 설치돼 있어야 한다(resume.ts ssrChunks). 아니면 codeOff가
          // 청크 안의 위치라 엉뚱한 코드를 해석한다.
          if (childDef.codeChunk !== null) {
            const name = vm.module.constpool[childDef.nameConstIndex];
            throw new Error(`quble: SSR이 그린 lazy 컴포넌트 ${name}의 청크가 resume 전에 설치되지 않았습니다.`);
          }
          walkStacks.scopeUidStack.push(vm.allocScopeUid(NO_PARENT_SCOPE_UID, startBranchBlockNode));
          const childTops = this.interpret(
            vm,
            childArgumentSourcePairs,
            childCompId,
            childDef.codeOff,
            childDef.codeOff + childDef.codeLen,
            startBranchBlockNode,
            // biome-ignore lint/style/noNonNullAssertion: RENDER 지점엔 PUSH_PATH_SEGMENT가 깐 segment가 있어 childPrefix는 non-null(바이트코드 순서 보장)
            childPrefix!,
            walkStacks.loopIndexStack.length / 2,
            walkStacks,
            childSlotPlaceholderContents,
          );
          walkStacks.scopeUidStack.pop();
          addTops(childTops);
          break;
        }
        case OP_IF: {
          pc = this.runIf(
            vm,
            pc,
            argumentSourcePairs,
            compId,
            pathPrefix,
            loopIndexBase,
            walkStacks,
            startBranchBlockNode,
            topsIfTop(),
          );
          break;
        }
        case OP_IF_EXPR: {
          pc = this.runIfExpr(
            vm,
            pc,
            argumentSourcePairs,
            compId,
            pathPrefix,
            loopIndexBase,
            walkStacks,
            startBranchBlockNode,
            topsIfTop(),
          );
          break;
        }
        case OP_FOR_RAW: {
          const count = Number(u16at()) || 0;
          const bodyStart = pc;
          const forEndPc = vm.cachedForEnd(bodyStart);
          this.inlineFor(
            vm,
            count,
            bodyStart,
            forEndPc,
            topsIfTop(),
            startBranchBlockNode,
            argumentSourcePairs,
            compId,
            pathPrefix,
            loopIndexBase,
            walkStacks,
          );
          pc = forEndPc + 1;
          break;
        }
        case OP_FOR_COUNT_VAR: {
          const scopeIndex = u8at();
          const offset = u8at();
          const ref = slotRef(argumentSourcePairs, scopeIndex);
          const kind = slotKind(argumentSourcePairs, scopeIndex);
          const bodyStart = pc;
          const forEndPc = vm.cachedForEnd(bodyStart);
          if (kind === CONST || kind === RAW) {
            this.inlineFor(
              vm,
              kind === RAW ? ref : Number(vm.module.constpool[ref]) || 0,
              bodyStart,
              forEndPc,
              topsIfTop(),
              startBranchBlockNode,
              argumentSourcePairs,
              compId,
              pathPrefix,
              loopIndexBase,
              walkStacks,
            );
          } else {
            this.reactiveCountFor(
              vm,
              ref + offset,
              NO_EDGE_START, // FOR_COUNT_VAR는 본문에 식 인스턴스가 없다(BYTECODE.md #5.2)
              bodyStart,
              forEndPc,
              topsIfTop(),
              startBranchBlockNode,
              argumentSourcePairs,
              compId,
              pathPrefix,
              loopIndexBase,
              walkStacks,
            );
          }
          pc = forEndPc + 1;
          break;
        }
        case OP_FOR_COUNT_EXPR: {
          // 횟수를 식으로 얻는다. IF_EXPR처럼 식 인스턴스를 부모 가지에 싣고 그 결과 leaf를 횟수 leaf로 구독한다.
          const localExprIndex = u8at();
          const bodyStart = pc;
          const forEndPc = vm.cachedForEnd(bodyStart);
          const { exprInstanceIndex, value } = vm.addExprInstance(
            vm.globalExprIndexOf(compId, localExprIndex),
            argumentSourcePairs,
            startBranchBlockNode,
            walkStacks,
            loopIndexBase,
          );
          this.reactiveCountFor(
            vm,
            vm.allocResultLeaf(exprInstanceIndex, value),
            exprInstanceIndex,
            bodyStart,
            forEndPc,
            topsIfTop(),
            startBranchBlockNode,
            argumentSourcePairs,
            compId,
            pathPrefix,
            loopIndexBase,
            walkStacks,
          );
          pc = forEndPc + 1;
          break;
        }
        case OP_FOR_ARRAY_VAR: {
          const scopeIndex = u8at();
          const offset = u8at();
          const arrayLeafIndex = slotRef(argumentSourcePairs, scopeIndex) + offset;
          const bodyStart = pc;
          const forEndPc = vm.cachedForEnd(bodyStart);
          this.reactiveArrayFor(
            vm,
            arrayLeafIndex,
            bodyStart,
            forEndPc,
            topsIfTop(),
            startBranchBlockNode,
            argumentSourcePairs,
            compId,
            pathPrefix,
            loopIndexBase,
            walkStacks,
          );
          pc = forEndPc + 1;
          break;
        }
        default: {
          throw new Error(`bad opcode 0x${op.toString(16)}`);
        }
      }
    }
    return tops;
  };

  // 안 변하는 @for - 각 회차를 지금 가지에 인라인한다. 회차 노드는 부모의 최상위(tops)로 모은다.
  inlineFor = (
    vm: VM,
    count: number,
    bodyStart: number,
    forEndPc: number,
    tops: ChildNode[] | null,
    startBranchBlockNode: number,
    argumentSourcePairs: TScope,
    compId: number,
    pathPrefix: string,
    loopIndexBase: number,
    walkStacks: TWalkStacks,
  ) => {
    for (let i = 0; i < count; i++) {
      const nodes = vm.buildIteration(
        RAW,
        i,
        bodyStart,
        forEndPc,
        startBranchBlockNode,
        scopeWithIteration(argumentSourcePairs, RAW, i, RAW, i),
        compId,
        pathPrefix,
        loopIndexBase,
        walkStacks,
      ) as ChildNode[]; // 이 해석기는 늘 배열을 낸다
      if (tops !== null) {
        for (const node of nodes) {
          tops.push(node);
        }
      }
    }
  };

  // 숫자 count 반응 @for. @for 블록과 처음 회차는 SSR 노드에 연결하고, count가 늘 때의 회차는 VM이 노드를 만든다.
  // countNode는 runtime-interpreter.ts reactiveCountFor와 같다.
  reactiveCountFor = (
    vm: VM,
    countLeafIndex: number,
    countNode: number,
    bodyStart: number,
    forEndPc: number,
    tops: ChildNode[] | null,
    branchBlockNode: number,
    argumentSourcePairs: TScope,
    compId: number,
    pathPrefix: string,
    loopIndexBase: number,
    walkStacks: TWalkStacks,
  ) => {
    const forBlockNode = vm.openForBlock(branchBlockNode, this.anchor());
    tops?.push(vm.blockOf(forBlockNode).anchor as Comment);

    const stacks = snapshotStacks(walkStacks);

    // 처음 회차는 SSR 노드에서 연결한다.
    const resumeIteration = (i: number) => {
      const newBranchBlockNode = vm.appendIteration(forBlockNode, countNode);
      vm.blockOf(newBranchBlockNode).nodes = vm.buildIteration(
        RAW,
        i,
        bodyStart,
        forEndPc,
        newBranchBlockNode,
        scopeWithIteration(argumentSourcePairs, RAW, i, RAW, i),
        compId,
        pathPrefix,
        loopIndexBase,
        stacks,
      ) as ChildNode[]; // 이 해석기는 늘 배열을 낸다
    };
    // count가 늘 때의 회차는 노드를 새로 만든다.
    const growIteration = (i: number) => {
      const newBranchBlockNode = vm.appendIteration(forBlockNode, countNode);
      vm.blockOf(newBranchBlockNode).nodes = nodesOf(
        vm.buildIteration(
          RAW,
          i,
          bodyStart,
          forEndPc,
          newBranchBlockNode,
          scopeWithIteration(argumentSourcePairs, RAW, i, RAW, i),
          compId,
          pathPrefix,
          loopIndexBase,
          stacks,
        ),
      );
    };

    const initial = Number(vm.store.get(countLeafIndex)) || 0;
    for (let i = 0; i < initial; i++) {
      resumeIteration(i);
    }

    const onCount = (v: unknown) => {
      vm.resizeFor(forBlockNode, Number(v) || 0, growIteration);
    };
    vm.subscribeOnBranch(branchBlockNode, countLeafIndex, onCount);
  };

  // 배열 반응 @for - reactiveCountFor와 같은 구조에서 회차변수 slot이 그 요소 leaf에 붙는다.
  reactiveArrayFor = (
    vm: VM,
    arrayLeafIndex: number,
    bodyStart: number,
    forEndPc: number,
    tops: ChildNode[] | null,
    branchBlockNode: number,
    argumentSourcePairs: TScope,
    compId: number,
    pathPrefix: string,
    loopIndexBase: number,
    walkStacks: TWalkStacks,
  ) => {
    const info = vm.arrayInfoOf(arrayLeafIndex);
    const sizeLeafIndex = vm.ensureIterationLeaves(info);

    const forBlockNode = vm.openForBlock(branchBlockNode, this.anchor());
    info.forBlockNodes.push(forBlockNode);
    tops?.push(vm.blockOf(forBlockNode).anchor as Comment);

    const stacks = snapshotStacks(walkStacks);

    // 배열 @for의 회차는 group 간선이 없다(runtime-interpreter.ts reactiveArrayFor와 같다).
    const resumeIteration = (i: number) => {
      const newBranchBlockNode = vm.appendIteration(forBlockNode, NO_EDGE_START);
      const indexLeaf = info.indexLeafIndices[i];
      vm.blockOf(newBranchBlockNode).nodes = vm.buildIteration(
        STORE,
        indexLeaf,
        bodyStart,
        forEndPc,
        newBranchBlockNode,
        scopeWithIteration(argumentSourcePairs, STORE, info.elemStartLeafIndices[i], STORE, indexLeaf),
        compId,
        pathPrefix,
        loopIndexBase,
        stacks,
      ) as ChildNode[]; // 이 해석기는 늘 배열을 낸다
    };
    const growIteration = (i: number) => {
      const newBranchBlockNode = vm.appendIteration(forBlockNode, NO_EDGE_START);
      const indexLeaf = info.indexLeafIndices[i];
      vm.blockOf(newBranchBlockNode).nodes = nodesOf(
        vm.buildIteration(
          STORE,
          indexLeaf,
          bodyStart,
          forEndPc,
          newBranchBlockNode,
          scopeWithIteration(argumentSourcePairs, STORE, info.elemStartLeafIndices[i], STORE, indexLeaf),
          compId,
          pathPrefix,
          loopIndexBase,
          stacks,
        ),
      );
    };

    for (let i = 0; i < info.elemStartLeafIndices.length; i++) {
      resumeIteration(i);
    }

    const onSize = () => {
      vm.resizeFor(forBlockNode, info.elemStartLeafIndices.length, growIteration);
    };
    vm.subscribeOnBranch(branchBlockNode, sizeLeafIndex, onSize);
  };

  // IF - 조건 슬롯을 그대로 조건 칸으로 쓴다. pc는 IF operand 직후이고 IF_END 다음 pc를 돌려준다.
  runIf = (
    vm: VM,
    pc: number,
    argumentSourcePairs: TScope,
    compId: number,
    pathPrefix: string,
    loopIndexBase: number,
    walkStacks: TWalkStacks,
    branchBlockNode: number,
    tops: ChildNode[] | null,
  ): number => {
    const condScopeIndex = this.code[pc++];
    const condOffset = this.code[pc++];
    const condIsConst = slotKind(argumentSourcePairs, condScopeIndex) === CONST;
    const condRef = slotRef(argumentSourcePairs, condScopeIndex);
    const condLeafIndex = condIsConst ? -1 : condRef + condOffset;
    return this.buildIfBlock(
      vm,
      pc,
      condLeafIndex,
      NO_EDGE_START, // IF는 본문에 식 인스턴스가 없다(BYTECODE.md #5.2) - 간선을 걸 대상이 없다
      condIsConst ? vm.module.constpool[condRef] : vm.store.get(condLeafIndex),
      argumentSourcePairs,
      compId,
      pathPrefix,
      loopIndexBase,
      walkStacks,
      branchBlockNode,
      tops,
    );
  };

  // IF_EXPR - 식의 결과를 담을 파생 칸을 잡고, 식이 읽는 칸을 구독해 다시 평가한다. 그 뒤는 IF와 같다.
  runIfExpr = (
    vm: VM,
    pc: number,
    argumentSourcePairs: TScope,
    compId: number,
    pathPrefix: string,
    loopIndexBase: number,
    walkStacks: TWalkStacks,
    branchBlockNode: number,
    tops: ChildNode[] | null,
  ): number => {
    const localExprIndex = this.code[pc++];
    const globalExprIndex = vm.globalExprIndexOf(compId, localExprIndex);
    const { exprInstanceIndex, value } = vm.addExprInstance(
      globalExprIndex,
      argumentSourcePairs,
      branchBlockNode,
      walkStacks,
      loopIndexBase,
    );
    const condLeafIndex = vm.allocResultLeaf(exprInstanceIndex, value);
    return this.buildIfBlock(
      vm,
      pc,
      condLeafIndex,
      exprInstanceIndex,
      vm.store.get(condLeafIndex),
      argumentSourcePairs,
      compId,
      pathPrefix,
      loopIndexBase,
      walkStacks,
      branchBlockNode,
      tops,
    );
  };

  // IF/IF_EXPR 공통 - @if 블록과 then/else 가지 블록을 만들고 지금 보이는 가지만 SSR 노드에 연결한다. 안 보이는
  // 가지는 VM이 lazyBuild를 심어 둔다(켜질 때 노드를 새로 만든다). resume하는 동안 VM의 해석기가 이 해석기라, VM이
  // 보이는 가지를 만들 때 SSR 노드를 연결한다.
  buildIfBlock = (
    vm: VM,
    pc: number,
    condLeafIndex: number,
    condNode: number,
    condInitial: unknown,
    argumentSourcePairs: TScope,
    compId: number,
    pathPrefix: string,
    loopIndexBase: number,
    walkStacks: TWalkStacks,
    branchBlockNode: number,
    tops: ChildNode[] | null,
  ): number => {
    const anchor = this.anchor();
    tops?.push(anchor);
    return vm.openIfBlock(
      pc,
      condLeafIndex,
      condNode,
      condInitial,
      argumentSourcePairs,
      compId,
      pathPrefix,
      loopIndexBase,
      walkStacks,
      branchBlockNode,
      anchor,
    );
  };
}

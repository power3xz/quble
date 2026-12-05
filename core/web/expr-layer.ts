// 식 인스턴스 풀 - 식 인스턴스(식 하나가 한 스코프에서 읽는 leaf들과 결과)를 풀에 두고 평가한다. 런타임 그래프가 이
// 풀을 들고 호출한다(runtime-graph.ts). 이 풀은 그래프를 모른다 - 평가할 때 필요한 것(입력 값, 바뀐 leaf 자리, 지난 값)은
// 인자로 받고, 읽은 leaf는 인자로 받은 배열에 넣어 그래프가 leaf 간선으로 건다.

import { FV_CONST, FV_EXPR, type TExprInputs, type TRef } from "./decode.ts";
import { type ExprEvaluator, NO_INPUT_VALUES, SKIP_NOTHING } from "./expr-eval.ts";
import { buildSkipPastOpsOfTriggers, MAX_TRIGGERS } from "./expr-skip-table.ts";
import type { LeafStoreSubject } from "./leaf-store.ts";
import { Pool } from "./pool-allocator.ts";
import type { TScope } from "./scope.ts";
import { ancestorScopeUid, type TScopeParentPool } from "./scope-uid.ts";

export type TExprInstance = {
  globalExprIndex: number;
  pairs: TScope;
  // 건너뛸 부분식이 있거나 READ_LEAF가 있는 계산 식만 갖는다(create). 나머지는 cache가 null이다.
  cache: unknown[] | null;
  // 식의 값을 write할 leaf. bindResultLeaf 전에는 undefined고, 없으면 평가한 값을 쓰지 않는다.
  resultLeaf: number | undefined;
  // 이 식 인스턴스가 있는 scope. 늘 식의 level과 같은 깊이의 scope다.
  scopeUid: number;
  // 계산 식을 평가할 때 평가기에 넘기는 입력 값. inputValues[i]가 입력 자리 i에 연결한 입력 인스턴스의 값이다. 입력이
  // 없거나 아직 연결하기 전이면 NO_INPUT_VALUES다. 처음 평가할 때 한 번 만들고 평가할 때마다 자리를 덮어쓴다.
  inputValues: unknown[];
};

// 공유 맵에 없다는 뜻. 식 인스턴스 번호를 돌려주는 findShared가 쓴다.
export const NOT_SHARED = -1;

// 식 인스턴스의 종류(kindOf). 그래프가 종류로 평가하는 방법을 고른다.
//   - 계산 식: 풀의 evaluate, reevaluate가 평가한다.
//   - 삼항: 그래프가 cond로 갈래를 고르고, 상수와 잎인 피연산자 값만 operandValue로 꺼낸다.
export const NODE_CALC = 0;
export const NODE_TERNARY = 1;
export type TNodeKind = typeof NODE_CALC | typeof NODE_TERNARY;

// 삼항의 입력 자리. 값 입력 간선의 label과 leaf 간선의 자리가 이 자리다.
export const COND_POSITION = 0;
export const THEN_POSITION = 1;
export const ELSE_POSITION = 2;

export class ExprInstancePool {
  pool: Pool<TExprInstance> = new Pool();
  evaluator: ExprEvaluator;
  store: LeafStoreSubject;
  // 공유 중인 식 인스턴스. shared[globalExprIndex].get(scopeUid)가 식 인스턴스 번호다.
  private shared: Array<Map<number, number>> = [];
  // runPartial이 다시 평가하며 실행한 읽기 명령을 모으는 배열. 평가할 때마다 배열을 만들지 않고 비우며 재사용한다.
  private partialReads: number[] = [];
  // 정적 그래프. globalExprIndex -> 식의 입력(decode.ts TModule.exprInputs)과 level(vm.ts exprLevels).
  private exprInputs: TExprInputs[];
  private exprLevels: number[];
  // 입력 식의 인스턴스를 둘 조상 scope를 찾는 부모 표. vm과 함께 쓴다.
  private scopeParentPool: TScopeParentPool;

  constructor(
    evaluator: ExprEvaluator,
    store: LeafStoreSubject,
    exprInputs: TExprInputs[],
    exprLevels: number[],
    scopeParentPool: TScopeParentPool,
  ) {
    this.evaluator = evaluator;
    this.store = store;
    this.exprInputs = exprInputs;
    this.exprLevels = exprLevels;
    this.scopeParentPool = scopeParentPool;
  }

  // 식 인스턴스를 만든다. 평가하지도 연결하지도 않는다 - 그래프가 노드로 더하고 입력을 연결한다(그래프의 createNode).
  //
  // cache는 건너뛸 부분식이 생길 수 있거나(mightSkip) READ_LEAF가 있는(hasIndexAccess) 계산 식만 둔다. READ_LEAF가
  // 있어도 주소가 잎 하나면(#A ReadLeaf, nums[pivot]) 건너뛸 것이 없는데, 구독을 옮기는 runPartial로 평가하려고 cache를
  // 둔다. 둘 다 없는 식(row.price - #R)과 삼항, trigger가 MAX_TRIGGERS개를 넘는 계산 식은 처음부터 평가한다. 같은
  // flush에서 읽는 leaf 여럿이 바뀌어도 flush가 인스턴스당 한 번만 평가하므로 한 번이면 된다. 삼항은 평가기를 거치지
  // 않아(그래프의 chooseBranch) 표를 보지 않는다.
  create = (globalExprIndex: number, pairs: TScope, scopeUid: number): number => {
    const exprInputs = this.exprInputs[globalExprIndex];
    const table = exprInputs.kind === "ternary" ? null : this.evaluator.skipTable(globalExprIndex);
    const reevaluatesPartially =
      table !== null &&
      table.triggerNumberToInstrPoses.length <= MAX_TRIGGERS &&
      (table.mightSkip || table.hasIndexAccess);
    const instance: TExprInstance = {
      globalExprIndex,
      pairs,
      cache: reevaluatesPartially ? new Array(table.opCount) : null,
      resultLeaf: undefined,
      scopeUid,
      inputValues:
        exprInputs.kind === "calc" && exprInputs.inputs.length > 0
          ? exprInputs.inputs.map(() => undefined)
          : NO_INPUT_VALUES,
    };
    return this.pool.alloc(instance);
  };

  kindOf = (exprInstanceIndex: number): TNodeKind =>
    this.exprInputsOf(exprInstanceIndex).kind === "ternary" ? NODE_TERNARY : NODE_CALC;

  // 평가할 때마다 읽는 입력의 수. 그 입력은 자리 0부터 이 수 미만에 있다. 계산 식은 입력 전부이고, 삼항은 cond가 식이면
  // cond 자리 하나다. 삼항의 갈래는 고를 때 연결하므로 들지 않는다.
  eagerInputCountOf = (exprInstanceIndex: number): number => {
    const exprInputs = this.exprInputsOf(exprInstanceIndex);
    if (exprInputs.kind === "ternary") {
      return exprInputs.cond.tag === FV_EXPR ? 1 : 0;
    }
    return exprInputs.inputs.length;
  };

  // 삼항의 입력 자리 position(cond, 참 갈래, 거짓 갈래)의 피연산자가 식인가.
  isExprOperand = (exprInstanceIndex: number, position: number): boolean =>
    this.operandAt(exprInstanceIndex, position).tag === FV_EXPR;

  pairsOf = (exprInstanceIndex: number): TScope => this.pool.entries[exprInstanceIndex].pairs;

  private exprInputsOf = (exprInstanceIndex: number): TExprInputs =>
    this.exprInputs[this.pool.entries[exprInstanceIndex].globalExprIndex];

  // 삼항의 입력 자리 position의 피연산자.
  private operandAt = (exprInstanceIndex: number, position: number): TRef => {
    const exprInputs = this.exprInputsOf(exprInstanceIndex) as Extract<TExprInputs, { kind: "ternary" }>;
    if (position === COND_POSITION) {
      return exprInputs.cond;
    }
    return position === THEN_POSITION ? exprInputs.thenBranch : exprInputs.elseBranch;
  };

  // 입력 자리 position에 들어가는 입력 식. 계산 식은 inputs[position], 삼항은 그 자리 피연산자의 식이다.
  inputGlobalExprIndexAt = (exprInstanceIndex: number, position: number): number => {
    const exprInputs = this.exprInputsOf(exprInstanceIndex);
    return exprInputs.kind === "ternary"
      ? this.operandAt(exprInstanceIndex, position).ref
      : exprInputs.inputs[position];
  };

  // 식 인스턴스(소비자)가 읽는 입력 식(inputGlobalExprIndex)의 인스턴스를 둘 scope. 입력 인스턴스는 입력 식의 level
  // 깊이 scope에 있고, 그 scope는 소비자 scope에서 부모를 (소비자 level - 입력 level)번 올라가 얻는다.
  //   @for (row of rows) { ${ok ? price * 2 : row.x} }에서 행의 삼항(level 1)이 읽는 price * 2(level 0)는 행 scope에서
  //   한 번 올라간 root scope에 두어, 인스턴스 하나를 모든 행이 함께 쓴다.
  inputScopeUidOf = (exprInstanceIndex: number, inputGlobalExprIndex: number): number => {
    const { globalExprIndex, scopeUid } = this.pool.entries[exprInstanceIndex];
    return ancestorScopeUid(
      this.scopeParentPool,
      scopeUid,
      this.exprLevels[globalExprIndex] - this.exprLevels[inputGlobalExprIndex],
    );
  };

  // 계산 식의 입력 자리 position에 이번에 요청한 입력 값을 담는다. 지난 값과 다르면 true다(Object.is로 비교한다 - NaN이
  // 그대로면 같다). 그래프가 평가할 때마다 입력을 요청해 자리마다 호출하고, true인 자리를 비트로 모아 reevaluate에 넘긴다.
  //   #1 = base - #0, inputs [0]이면 inputValues [#0의 값]
  setInputValue = (exprInstanceIndex: number, position: number, value: unknown): boolean => {
    const values = this.pool.entries[exprInstanceIndex].inputValues;
    if (Object.is(value, values[position])) {
      return false;
    }
    values[position] = value;
    return true;
  };

  // 계산 식의 trigger 수(expr-skip-table.ts). 그래프가 처음 평가할 때 이 길이의 leaf 목록을 잡아 evaluate에 넘긴다.
  triggerCountOf = (exprInstanceIndex: number): number =>
    this.evaluator.skipTable(this.pool.entries[exprInstanceIndex].globalExprIndex).triggerNumberToInstrPoses.length;

  // 계산 식을 처음 평가해 값을 돌려준다. 입력 값은 그래프가 setInputValue로 담아 두었다. trigger마다 읽은 leafIndex를
  // leaves(길이가 trigger 수이고 -1로 채운 배열)의 trigger 번호 자리에 넣는다 - 그래프가 그 목록으로 leaf 간선을 건다.
  evaluate = (exprInstanceIndex: number, leaves: number[]): unknown => {
    const { globalExprIndex, pairs, cache, inputValues } = this.pool.entries[exprInstanceIndex];
    const expr = this.evaluator.exprBytes[globalExprIndex];
    const table = this.evaluator.skipTable(globalExprIndex);
    return this.evaluator.evalExpr(expr, pairs, table, cache, inputValues, leaves);
  };

  // 계산 식을 다시 평가해 값을 돌려준다. changedLeafPositions는 마지막으로 평가한 뒤 leaf가 바뀐 leaf 간선 자리, 곧
  // 바뀐 trigger의 비트이고, changedInputPositions는 값이 바뀐 입력 자리의 비트다. 둘 다 0이면 평가하지 않고 previous(지난 값)를
  // 돌려준다. 바뀐 자리가 32를 넘으면 비트가 겹치지만 0인지는 맞다.
  //
  // READ_LEAF나 ELEM_AT이 있는 식(hasIndexAccess)은 실행한 읽기 명령마다 [trigger 번호, leafIndex]를 rereadLeaves에
  // 이어 붙인다. 그래프가 그 자리의 leaf 간선을 고친다. 다른 식은 읽는 leaf가 scope로 정해져 바뀌지 않아 넣지 않는다.
  //
  // cache가 있는 계산 식은 runPartial이, 나머지는 runFromScratch가 평가한다.
  reevaluate = (
    exprInstanceIndex: number,
    changedLeafPositions: number,
    changedInputPositions: number,
    previous: unknown,
    rereadLeaves: number[],
  ): unknown => {
    if (changedLeafPositions === 0 && changedInputPositions === 0) {
      return previous;
    }
    if (this.pool.entries[exprInstanceIndex].cache !== null) {
      return this.runPartial(exprInstanceIndex, changedLeafPositions, changedInputPositions, rereadLeaves);
    }
    return this.runFromScratch(exprInstanceIndex, rereadLeaves);
  };

  // 그래프가 다시 평가한 값이 지난 값과 다를 때 호출한다. 결과 leaf가 있으면 write한다. 통지하지 않는다.
  writeResult = (exprInstanceIndex: number, value: unknown): void => {
    const { resultLeaf } = this.pool.entries[exprInstanceIndex];
    if (resultLeaf !== undefined) {
      this.store.write(resultLeaf, value);
    }
  };

  // cache가 없는 식을 처음부터 다시 평가한다.
  private runFromScratch = (exprInstanceIndex: number, rereadLeaves: number[]): unknown => {
    const { globalExprIndex, pairs, inputValues } = this.pool.entries[exprInstanceIndex];
    const expr = this.evaluator.exprBytes[globalExprIndex];
    const table = this.evaluator.skipTable(globalExprIndex);
    if (!table.hasIndexAccess) {
      return this.evaluator.runExpr(expr, pairs, null, null, SKIP_NOTHING, null, inputValues);
    }
    const reads = this.partialReads;
    reads.length = 0;
    const value = this.evaluator.runExpr(expr, pairs, null, null, SKIP_NOTHING, reads, inputValues);
    this.pushRereadLeaves(table.instrPosToTriggerNumber, reads, rereadLeaves);
    return value;
  };

  // 실행한 읽기 명령(reads의 [leafIndex, 명령 위치, ...])마다 [trigger 번호, leafIndex]를 rereadLeaves에 이어 붙인다.
  private pushRereadLeaves = (
    instrPosToTriggerNumber: Uint8Array,
    reads: readonly number[],
    rereadLeaves: number[],
  ): void => {
    for (let i = 0; i < reads.length; i += 2) {
      rereadLeaves.push(instrPosToTriggerNumber[reads[i + 1]], reads[i]);
    }
  };

  // 그래프가 삼항을 평가할 때(chooseBranch) 입력 자리 position(cond, 참 갈래, 거짓 갈래)의 피연산자 값을 꺼낸다. 식인
  // 피연산자는 그래프가 입력 노드로 읽어 여기 오지 않는다. 상수는 상수풀, 잎은 슬롯의 값이다.
  operandValue = (exprInstanceIndex: number, position: number): unknown => {
    const operand = this.operandAt(exprInstanceIndex, position);
    if (operand.tag === FV_CONST) {
      return this.evaluator.constpool[operand.ref];
    }
    const { pairs } = this.pool.entries[exprInstanceIndex];
    return this.evaluator.slotValue(pairs, operand.ref, operand.offset, 0, null);
  };

  // store leaf의 값. 그래프가 leaf 간선을 건 삼항 피연산자를 다시 꺼낼 때, 피연산자에서 leafIndex를 다시 구하지 않고
  // 걸어 둔 leafIndex로 읽는다.
  leafValue = (leafIndex: number): unknown => this.store.get(leafIndex);

  // 삼항의 입력 자리 position의 피연산자가 읽는 leafIndex. 상수이거나 store leaf가 아니면 -1이다. 그래프가 이 leaf로
  // leaf 간선을 건다.
  operandLeafIndexOf = (exprInstanceIndex: number, position: number): number => {
    const operand = this.operandAt(exprInstanceIndex, position);
    if (operand.tag === FV_CONST) {
      return -1;
    }
    const { pairs } = this.pool.entries[exprInstanceIndex];
    return this.evaluator.slotLeafIndex(pairs, operand.ref, operand.offset);
  };

  // 식(globalExprIndex)을 인스턴스 없이 pairs로 한 번 평가한다. 구독하지 않고 store에 쓰지 않는다. 삼항은 cond를
  // 평가한 뒤 고른 갈래만 평가하고, 입력이 있는 계산 식은 입력 식을 먼저 같은 방식으로 평가해 inputValues로 넘긴다. 발화 때 payload와
  // context 값을 낼 때 VM이 호출한다 - 그 값은 발화 순간 한 번만 필요해 구독으로 최신을 유지하지 않는다.
  //   n - (open ? n : 0) 에서 open이 false면 삼항이 거짓 갈래 0을 내고, 계산 식이 inputValues [0]으로 n - 0을 평가한다.
  evaluateOnce = (globalExprIndex: number, pairs: TScope): unknown => {
    const exprInputs = this.exprInputs[globalExprIndex];
    if (exprInputs.kind === "ternary") {
      const cond = this.readOperandOnce(exprInputs.cond, pairs);
      return this.readOperandOnce(cond ? exprInputs.thenBranch : exprInputs.elseBranch, pairs);
    }
    const inputValues =
      exprInputs.inputs.length === 0
        ? NO_INPUT_VALUES
        : exprInputs.inputs.map((input) => this.evaluateOnce(input, pairs));
    const expr = this.evaluator.exprBytes[globalExprIndex];
    return this.evaluator.runExpr(expr, pairs, null, null, SKIP_NOTHING, null, inputValues);
  };

  // evaluateOnce가 삼항 피연산자의 값을 낸다. 상수는 상수풀, 식은 evaluateOnce로 평가한 값, 잎은 슬롯의 값이다.
  private readOperandOnce = (operand: TRef, pairs: TScope): unknown => {
    if (operand.tag === FV_CONST) {
      return this.evaluator.constpool[operand.ref];
    }
    if (operand.tag === FV_EXPR) {
      return this.evaluateOnce(operand.ref, pairs);
    }
    return this.evaluator.slotValue(pairs, operand.ref, operand.offset, 0, null);
  };

  // 식이 돌려준 값을 쓸 결과 leaf를 연결한다.
  bindResultLeaf = (exprInstanceIndex: number, resultLeafIndex: number): void => {
    this.pool.entries[exprInstanceIndex].resultLeaf = resultLeafIndex;
  };

  // 스코프 인스턴스(scopeUid)에서 식(globalExprIndex)을 이미 공유 중이면 그 식 인스턴스 번호, 없으면 NOT_SHARED.
  findShared = (globalExprIndex: number, scopeUid: number): number =>
    this.shared[globalExprIndex]?.get(scopeUid) ?? NOT_SHARED;

  // 식 인스턴스를 자기 (globalExprIndex, scopeUid)로 공유 맵에 올린다. 인스턴스를 반납할 때 free가 지운다.
  markShared = (exprInstanceIndex: number): void => {
    const { globalExprIndex, scopeUid } = this.pool.entries[exprInstanceIndex];
    const byScopeUid = this.shared[globalExprIndex] ?? new Map<number, number>();
    byScopeUid.set(scopeUid, exprInstanceIndex);
    this.shared[globalExprIndex] = byScopeUid;
  };

  // 식 인스턴스의 결과를 쓰는 leaf. bindResultLeaf 전에는 undefined다. 공유한 인스턴스를 두 번째로 든 자리가 같은
  // 결과 leaf를 구독하려고 읽는다.
  resultLeafOf = (exprInstanceIndex: number): number | undefined => this.pool.entries[exprInstanceIndex].resultLeaf;

  // 그래프가 노드를 반납할 때(freeIfUnheld) 호출한다. 공유 키, 결과 leaf, 풀 번호를 반납한다. leaf 간선은 그래프가
  // 지운다.
  free = (exprInstanceIndex: number): void => {
    const instance = this.pool.entries[exprInstanceIndex];
    // 맵의 그 키가 이 인스턴스를 가리킬 때만 지운다. 같은 식을 @for 안(공유)과 밖(공유 안 함)에서 쓰면 두 인스턴스의
    // (globalExprIndex, scopeUid)가 같아, 키만 보고 지우면 공유하지 않은 쪽을 반납할 때 공유한 쪽의 항목이 빠진다.
    const byScopeUid = this.shared[instance.globalExprIndex];
    if (byScopeUid?.get(instance.scopeUid) === exprInstanceIndex) {
      byScopeUid.delete(instance.scopeUid);
    }
    if (instance.resultLeaf !== undefined) {
      this.store.free(instance.resultLeaf, 1);
    }
    this.pool.release(exprInstanceIndex);
  };

  clear = (): void => {
    this.pool.clear();
    this.shared = [];
  };

  // cache가 있는 계산 식을 다시 평가한다. 바뀐 trigger(leaf와 입력) 전체로 건너뛰기 표를 골라 한꺼번에 평가한다.
  // trigger마다 따로 평가하면 먼저 평가한 쪽이 다른 부분식의 cache에 든 옛 값을 섞어 쓴다. 값이 바뀐 입력의 trigger
  // 비트는 바뀐 leaf 자리 비트에 더한다. READ_LEAF가 있는 식(hasIndexAccess)만 다시 평가하며 실행한 읽기 명령을 모은다.
  // 다른 식은 읽는 leaf가 바뀌지 않아 모으지 않는다 - 모으면 slotValue가 읽을 때마다 push해 다시 평가가 느려진다.
  private runPartial = (
    exprInstanceIndex: number,
    changedLeafPositions: number,
    changedInputPositions: number,
    rereadLeaves: number[],
  ): unknown => {
    const instance = this.pool.entries[exprInstanceIndex];
    const { globalExprIndex, pairs } = instance;
    const expr = this.evaluator.exprBytes[globalExprIndex];
    const table = this.evaluator.skipTable(globalExprIndex);
    const cache = instance.cache as unknown[];
    let changedTriggerMask = changedLeafPositions;
    // 값이 바뀐 입력의 trigger 비트를 켠다.
    for (let rest = changedInputPositions; rest !== 0; ) {
      const inputPosition = 31 - Math.clz32(rest);
      changedTriggerMask |= 1 << table.inputPositionToTriggerNumber[inputPosition];
      rest &= ~(1 << inputPosition);
    }
    // trigger 하나만 바뀌면 식 정의가 공유하는 표를 쓴다. 둘 이상이면 그 trigger들을 모두 품지 않은 부분식의
    // 표를 만든다(부모가 같은 칸을 두 prop으로 넘긴 경우도 여기다).
    const skipPastOps =
      (changedTriggerMask & (changedTriggerMask - 1)) === 0
        ? table.triggerNumberToSkipPastOps[31 - Math.clz32(changedTriggerMask)]
        : buildSkipPastOpsOfTriggers(table, expr, changedTriggerMask);
    if (!table.hasIndexAccess) {
      return this.evaluator.reevalExpr(expr, pairs, table, cache, skipPastOps, null, instance.inputValues);
    }
    const reads = this.partialReads;
    reads.length = 0;
    const value = this.evaluator.reevalExpr(expr, pairs, table, cache, skipPastOps, reads, instance.inputValues);
    // 건너뛴 부분식 안의 명령은 실행되지 않아 reads에 없고, 읽는 leaf도 그대로다.
    this.pushRereadLeaves(table.instrPosToTriggerNumber, reads, rereadLeaves);
    return value;
  };
}

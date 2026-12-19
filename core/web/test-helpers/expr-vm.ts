// 식 바이트만으로 VM을 만든다(컴파일러 없이). VM이 store, 식 인스턴스 풀, 런타임 그래프를 만들고 통지 전 단계로
// 엮는다 - 셋을 함께 검증하는 테스트가 사용한다.
//
// 식의 입력은 exprInputs로 받고, 없으면 모두 입력이 없는 계산 식이다. 모듈에 컴포넌트 def가 없어 VM이 식의 level을
// 구하지 못하므로 levels로 채운다. 없으면 모두 level 0이다.

import type { TExprInputs } from "../decode.ts";
import { Pool } from "../pool-allocator.ts";
import { RuntimeInterpreter } from "../runtime-interpreter.ts";
import { VM } from "../vm.ts";

export const vmOf = (
  leaves: unknown[],
  exprBytes: Uint8Array[],
  exprInputs: TExprInputs[] = exprBytes.map(() => ({ kind: "calc", inputs: [] })),
  levels: number[] = exprBytes.map(() => 0),
): VM => {
  const module = {
    code: new Uint8Array(),
    constpool: [],
    types: [],
    compiledSteps: [],
    leafCounts: [],
    defs: [],
    globalExprBase: [],
    exprBytes,
    exprInputs,
    installedChunks: new Set<number>(),
  };
  const vm = new VM(module, {}, [], new Set(), leaves, new Pool(), [], new RuntimeInterpreter());
  // 풀이 VM과 같은 배열을 들고 있어 채우면 풀도 본다.
  vm.exprLevels.push(...levels);
  return vm;
};

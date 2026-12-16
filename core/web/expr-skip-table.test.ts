import assert from "node:assert/strict";
import { test } from "node:test";
import {
  EXPR_ADD,
  EXPR_AND,
  EXPR_CONST_IF,
  EXPR_ELEM_AT,
  EXPR_FIELD_AT,
  EXPR_GT,
  EXPR_JOIN,
  EXPR_LOAD_ARRAY_LENGTH,
  EXPR_LOAD_CONST,
  EXPR_LOAD_INPUT,
  EXPR_LOAD_SMALL_INT,
  EXPR_LOAD_STRING_LENGTH,
  EXPR_LOAD_TRUE,
  EXPR_LOAD_VAR,
  EXPR_MUL,
  EXPR_NEG,
  EXPR_OR,
  EXPR_READ_LEAF,
  EXPR_SUB,
} from "./expr-opcode.ts";
import { buildSkipPastOps, buildSkipPastOpsOfTriggers, buildSkipTable, CHAIN_END } from "./expr-skip-table.ts";

// LOAD_VAR는 opcode, scope_index, offset으로 3바이트다. 테스트의 슬롯은 모두 scope 0이고 offset으로
// 변수를 구별한다.
const v = (offset: number) => [EXPR_LOAD_VAR, 0, offset];
const bytes = (...parts: (number | number[])[]) => Uint8Array.from(parts.flat());

// 건너뛸 부분식이 있는 식의 표. 없으면 buildSkipTable이 null을 돌려주므로 여기서 실패한다.
const tableOf = (expr: Uint8Array) => {
  const table = buildSkipTable(expr);
  assert.ok(table);
  return table;
};

// 길이 len인 사슬 표를 모두 CHAIN_END로 채우고 entries에 적은 위치에만 값을 넣는다.
// (5, { 0: 4 }) -> [4, CHAIN_END, CHAIN_END, CHAIN_END, CHAIN_END]
const chain = (len: number, entries: Record<number, number>) => {
  const table = new Uint8Array(len).fill(CHAIN_END);
  for (const [position, value] of Object.entries(entries)) {
    table[Number(position)] = value;
  }
  return table;
};

// ((a + b) * c) - (d + e)
//   위치  0          3          6    7          10   11         14         17   18
//         LOAD_VAR a LOAD_VAR b ADD  LOAD_VAR c MUL  LOAD_VAR d LOAD_VAR e ADD  SUB
const MIXED = bytes(v(0), v(1), EXPR_ADD, v(2), EXPR_MUL, v(3), v(4), EXPR_ADD, EXPR_SUB);

test("같은 위치에서 시작하는 부분식들을 바깥부터 잇는다", () => {
  const table = tableOf(MIXED);
  // 위치 0에서 식 전체(18), (a + b) * c(10), a + b(6)가, 위치 11에서 d + e(17)가 시작한다.
  assert.deepEqual(table.sameStartOpChain, chain(19, { 0: 18, 18: 10, 10: 6, 11: 17 }));
});

test("연산마다 캐시 번호를 매기고 연산 수를 센다", () => {
  const table = tableOf(MIXED);
  assert.deepEqual(
    [
      table.opInstrPosToCacheIndex[6],
      table.opInstrPosToCacheIndex[10],
      table.opInstrPosToCacheIndex[17],
      table.opInstrPosToCacheIndex[18],
    ],
    [0, 1, 2, 3],
  );
  assert.equal(table.opCount, 4);
});

test("단항 연산은 자식 하나를 왼쪽 자식으로 쳐 같은 위치에서 시작한다", () => {
  // -(a + b) * c
  //   위치  0          3          6    7    8          11
  //         LOAD_VAR a LOAD_VAR b ADD  NEG  LOAD_VAR c MUL
  // 위치 0에서 식 전체(11), -(a + b)(7), a + b(6)가 시작한다.
  const table = tableOf(bytes(v(0), v(1), EXPR_ADD, EXPR_NEG, v(2), EXPR_MUL));
  assert.deepEqual(table.sameStartOpChain, chain(12, { 0: 11, 11: 7, 7: 6 }));
  assert.equal(table.opCount, 3);
});

test("operand 길이가 다른 명령도 위치를 맞게 센다", () => {
  // true && (n + 5) || m
  //   위치  0         1          4                6    7    8          11
  //         LOAD_TRUE LOAD_VAR n LOAD_SMALL_INT 5 ADD  AND  LOAD_VAR m OR
  // LOAD_TRUE는 1바이트, LOAD_VAR는 3바이트, LOAD_SMALL_INT는 2바이트다.
  const table = tableOf(bytes(EXPR_LOAD_TRUE, v(0), EXPR_LOAD_SMALL_INT, 5, EXPR_ADD, EXPR_AND, v(1), EXPR_OR));
  assert.deepEqual(table.sameStartOpChain, chain(12, { 0: 11, 11: 7, 1: 6 }));
});

test("배열 인덱스 접근의 요소 칸을 읽는 명령(READ_LEAF)도 trigger로 치고 건너뛰는 표를 만든다", () => {
  // a[i].b + x
  //   위치  0          3          6       7          9         10         13
  //         LOAD_VAR a LOAD_VAR i ELEM_AT FIELD_AT 0 READ_LEAF LOAD_VAR x ADD
  // FIELD_AT은 operand(필드 거리)까지 2바이트다. 위치 0에서 식 전체(13), a[i].b(9), a[i].b의
  // leafIndex(7), a[i]의 leafIndex(6)가 시작한다.
  const table = tableOf(bytes(v(0), v(1), EXPR_ELEM_AT, EXPR_FIELD_AT, 0, EXPR_READ_LEAF, v(2), EXPR_ADD));
  // trigger는 a(0), i(1), ELEM_AT(2), READ_LEAF(3), x(4)
  assert.deepEqual(
    table.triggerNumberToInstrPoses,
    [[0], [3], [6], [9], [10]].map((p) => Uint8Array.from(p)),
  );
  // i(3)가 바뀌면 a[i].b 전체와 루트가 i를 품어 건너뛸 것이 없다.
  assert.deepEqual(table.triggerNumberToSkipPastOps[1], {});
  // READ_LEAF가 읽는 요소 칸(9)이 바뀌면, 그 칸의 leafIndex를 내는 a[i].b의 앞부분(0~7)은 그대로라
  // 지난번 leafIndex를 쓰고 READ_LEAF만 다시 읽는다.
  assert.deepEqual(table.triggerNumberToSkipPastOps[3], { 0: 7 });
  // x(10)가 바뀌면 a[i].b(0~9)를 건너뛴다.
  assert.deepEqual(table.triggerNumberToSkipPastOps[4], { 0: 9 });
});

test("class 배열의 JOIN과 CONST_IF도 부분식으로 쳐서 바뀌지 않은 요소를 건너뛴다", () => {
  // ["row", a, "x": b]
  //   위치  0              3          6      9          12           15
  //         LOAD_CONST "row" LOAD_VAR a JOIN " " LOAD_VAR b CONST_IF "x" JOIN " "
  // 상수 번호 operand가 2바이트라 셋 다 3바이트다. 위치 0에서 식 전체(15), "row" a(6)가, 위치 9에서
  // "x": b(12)가 시작한다.
  const table = tableOf(
    bytes(EXPR_LOAD_CONST, 0, 0, v(0), EXPR_JOIN, 1, 0, v(1), EXPR_CONST_IF, 2, 0, EXPR_JOIN, 1, 0),
  );
  assert.deepEqual(table.sameStartOpChain, chain(18, { 0: 15, 15: 6, 9: 12 }));
  // b(9)가 바뀌면 앞쪽 "row" a(0~6)는 지난 값을 쓴다.
  assert.deepEqual(table.triggerNumberToSkipPastOps[1], { 0: 6 });
  // a(3)가 바뀌면 "x": b(9~12)는 지난 값을 쓴다.
  assert.deepEqual(table.triggerNumberToSkipPastOps[0], { 9: 12 });
});

test("mightSkip은 바뀐 trigger에 따라 건너뛸 부분식이 생길 수 있을 때만 참이다", () => {
  assert.equal(tableOf(MIXED).mightSkip, true);
  // a - b: 어느 쪽이 바뀌어도 식 전체를 다시 평가한다.
  assert.equal(tableOf(bytes(v(0), v(1), EXPR_SUB)).mightSkip, false);
});

test("hasIndexAccess는 식에 READ_LEAF나 ELEM_AT이 있을 때만 참이다", () => {
  // 인덱스 접근 a[i].b는 주소 식 a[i]와 값 읽기 식 #0.b로 나뉜다.
  //   주소 식      LOAD_VAR a LOAD_VAR i ELEM_AT
  //   값 읽기 식   LOAD_INPUT 0 FIELD_AT 0 READ_LEAF
  assert.equal(tableOf(bytes(v(0), v(1), EXPR_ELEM_AT)).hasIndexAccess, true);
  assert.equal(tableOf(bytes(EXPR_LOAD_INPUT, 0, EXPR_FIELD_AT, 0, EXPR_READ_LEAF)).hasIndexAccess, true);
  assert.equal(tableOf(MIXED).hasIndexAccess, false);
});

test("ELEM_AT은 배열의 길이 칸을 읽는 trigger다 - 길이 칸이 바뀌면 인덱스 식을 건너뛰고 ELEM_AT만 다시 평가한다", () => {
  // 주소 식 rows[pivot + 1]
  //   위치  0             3              6                8    9
  //         LOAD_VAR rows LOAD_VAR pivot LOAD_SMALL_INT 1 ADD  ELEM_AT
  const table = tableOf(bytes(v(0), v(1), EXPR_LOAD_SMALL_INT, 1, EXPR_ADD, EXPR_ELEM_AT));
  // trigger는 rows(0), pivot(1), ELEM_AT(2)
  assert.deepEqual(
    table.triggerNumberToInstrPoses,
    [[0], [3], [9]].map((p) => Uint8Array.from(p)),
  );
  // 길이 칸이 바뀌어도 pivot + 1(3~8)은 그대로라 지난번 값을 쓴다.
  assert.deepEqual(table.triggerNumberToSkipPastOps[2], { 3: 8 });
});

test("operand가 붙은 FIELD_AT에서 끝나는 부분식을 건너뛰면 그 operand 다음 명령부터 이어 본다", () => {
  // a[i].b + (c + d), b는 요소의 둘째 필드라 FIELD_AT 1
  //   위치  0          3          6       7          9         10         13         16   17
  //         LOAD_VAR a LOAD_VAR i ELEM_AT FIELD_AT 1 READ_LEAF LOAD_VAR c LOAD_VAR d ADD  ADD
  const table = tableOf(
    bytes(v(0), v(1), EXPR_ELEM_AT, EXPR_FIELD_AT, 1, EXPR_READ_LEAF, v(2), v(3), EXPR_ADD, EXPR_ADD),
  );
  // READ_LEAF(trigger 3)가 읽는 요소 칸(9)이 바뀌면 a[i].b의 leafIndex(0~7)를 건너뛰고 9로 간다. 8은 FIELD_AT의
  // operand 1이라 명령으로 읽으면 안 된다. 이어서 c + d(10~16)도 건너뛴다.
  assert.deepEqual(table.triggerNumberToSkipPastOps[3], { 0: 7, 10: 16 });
});

test("READ_LEAF와 ELEM_AT은 둘이 같은 칸을 읽을 수 있어도 명령마다 따로 trigger다", () => {
  // a[i].b + a[i].b
  //   위치  0 LOAD_VAR a ... 6 ELEM_AT ... 9 READ_LEAF, 10 LOAD_VAR a ... 16 ELEM_AT ... 19 READ_LEAF, 20 ADD
  const one = [v(0), v(1), EXPR_ELEM_AT, EXPR_FIELD_AT, 0, EXPR_READ_LEAF];
  const table = tableOf(bytes(...one, ...one, EXPR_ADD));
  // a와 i는 두 번씩 나와 한 trigger로 묶이고, ELEM_AT 둘과 READ_LEAF 둘은 따로다.
  assert.deepEqual(
    table.triggerNumberToInstrPoses,
    [[0, 10], [3, 13], [6], [9], [16], [19]].map((p) => Uint8Array.from(p)),
  );
});

test("입력 식의 값을 올리는 명령(LOAD_INPUT)도 trigger로 치고, 같은 입력 자리는 같은 trigger다", () => {
  // (a * b + #1) - (#0 + #1)   (#i는 i번 입력 식의 값)
  //   위치  0          3          6    7            9    10           12           14   15
  //         LOAD_VAR a LOAD_VAR b MUL  LOAD_INPUT 1 ADD  LOAD_INPUT 0 LOAD_INPUT 1 ADD  SUB
  const table = tableOf(
    bytes(
      v(0),
      v(1),
      EXPR_MUL,
      EXPR_LOAD_INPUT,
      1,
      EXPR_ADD,
      EXPR_LOAD_INPUT,
      0,
      EXPR_LOAD_INPUT,
      1,
      EXPR_ADD,
      EXPR_SUB,
    ),
  );
  // a=0, b=1, #1=2, #0=3
  assert.deepEqual(
    table.triggerNumberToInstrPoses,
    [[0], [3], [7, 12], [10]].map((p) => Uint8Array.from(p)),
  );
  assert.deepEqual(table.inputPositionToTriggerNumber, Uint8Array.from([3, 2]));
  // #0만 바뀌면 a * b + #1(0~9)을 건너뛴다.
  assert.deepEqual(table.triggerNumberToSkipPastOps[3], { 0: 9 });
});

test("칸을 읽는 명령을 trigger로 묶어 번호를 매긴다", () => {
  const table = tableOf(MIXED);
  assert.deepEqual(
    table.triggerNumberToInstrPoses,
    [[0], [3], [7], [11], [14]].map((p) => Uint8Array.from(p)),
  );
  assert.deepEqual(
    [
      table.instrPosToTriggerNumber[0],
      table.instrPosToTriggerNumber[3],
      table.instrPosToTriggerNumber[7],
      table.instrPosToTriggerNumber[11],
      table.instrPosToTriggerNumber[14],
    ],
    [0, 1, 2, 3, 4],
  );
});

test("같은 슬롯이라도 값 칸과 길이 칸은 다른 trigger다", () => {
  // a + a.length + items.length   (a는 문자열, items는 배열이고 둘 다 offset 0 슬롯이라고 친다)
  //   위치  0          3                    6    7                 10
  //         LOAD_VAR a LOAD_STRING_LENGTH a ADD  LOAD_ARRAY_LENGTH a ADD
  // LOAD_VAR와 LOAD_STRING_LENGTH는 a의 값 칸을, LOAD_ARRAY_LENGTH는 길이 칸을 읽는다.
  const table = tableOf(bytes(v(0), EXPR_LOAD_STRING_LENGTH, 0, 0, EXPR_ADD, EXPR_LOAD_ARRAY_LENGTH, 0, 0, EXPR_ADD));
  assert.deepEqual(
    table.triggerNumberToInstrPoses,
    [[0, 3], [7]].map((p) => Uint8Array.from(p)),
  );
});

test("trigger마다 바뀐 잎에서 루트로 가는 길 옆의 부분식을 건너뛰는 표를 만든다", () => {
  const table = tableOf(MIXED);
  // a(0)가 바뀌면 길은 ADD(6), MUL(10), SUB(18)이다. 옆의 d + e(11~17)를 건너뛴다.
  assert.deepEqual(table.triggerNumberToSkipPastOps[0], { 11: 17 });
  // c(7)가 바뀌면 길은 MUL(10), SUB(18)이다. 옆의 a + b(0~6), d + e(11~17)를 건너뛴다.
  assert.deepEqual(table.triggerNumberToSkipPastOps[2], { 0: 6, 11: 17 });
  // d(11)가 바뀌면 길은 ADD(17), SUB(18)이다. 옆의 (a + b) * c(0~10)를 건너뛴다.
  assert.deepEqual(table.triggerNumberToSkipPastOps[3], { 0: 10 });
});

test("trigger가 여러 위치에서 읽히면 모든 위치가 함께 바뀐 것으로 본다", () => {
  // (a + b) * (a - c)
  //   위치  0          3          6    7          10         13   14
  //         LOAD_VAR a LOAD_VAR b ADD  LOAD_VAR a LOAD_VAR c SUB  MUL
  const table = tableOf(bytes(v(0), v(1), EXPR_ADD, v(0), v(2), EXPR_SUB, EXPR_MUL));
  // a는 위치 0과 7에서 읽는다. 두 길이 ADD, SUB, MUL을 모두 지나 건너뛸 것이 없다.
  assert.deepEqual(table.triggerNumberToSkipPastOps[0], {});
  // b(3)만 바뀌면 a - c(7~13)를 건너뛴다.
  assert.deepEqual(table.triggerNumberToSkipPastOps[1], { 7: 13 });
  // c(10)만 바뀌면 a + b(0~6)를 건너뛴다.
  assert.deepEqual(table.triggerNumberToSkipPastOps[2], { 0: 6 });
});

test("어느 trigger가 바뀌어도 건너뛸 부분식이 없어도 표를 만든다", () => {
  // a - b: 어느 쪽이 바뀌어도 식 전체를 다시 평가한다. 잎은 읽는 비용이 cache와 같아 건너뛰지 않는다.
  assert.deepEqual(tableOf(bytes(v(0), v(1), EXPR_SUB)).triggerNumberToSkipPastOps, [{}, {}]);
  // a > 50: trigger가 하나라 모든 연산이 그 trigger를 품는다.
  assert.deepEqual(tableOf(bytes(v(0), EXPR_LOAD_SMALL_INT, 50, EXPR_GT)).triggerNumberToSkipPastOps, [{}]);
  // 연산이 없는 식
  assert.deepEqual(tableOf(bytes(v(0))).triggerNumberToSkipPastOps, [{}]);
});

test("서로 다른 trigger가 같은 칸을 가리키면 위치를 합쳐 표를 만든다", () => {
  const table = tableOf(MIXED);
  // d(11)와 e(14)가 같은 칸이면 (a + b) * c(0~10)만 건너뛰고, d + e는 다시 평가한다.
  assert.deepEqual(buildSkipPastOps(table, MIXED, Uint8Array.of(11, 14)), { 0: 10 });
});

test("식에 없는 칸이면 식 전체를 건너뛴다", () => {
  const table = tableOf(MIXED);
  assert.deepEqual(buildSkipPastOps(table, MIXED, new Uint8Array(0)), { 0: 18 });
});

// trigger a=0, b=1, c=2, d=3, e=4. 바뀐 trigger는 번호를 비트로 모은 정수로 넘긴다. a와 c가 바뀌면 0b101.
const maskOf = (...triggerNumbers: number[]) => triggerNumbers.reduce((mask, n) => mask | (1 << n), 0);

test("바뀐 trigger가 여럿이면 그 trigger들을 하나도 품지 않은 부분식만 건너뛴다", () => {
  const table = tableOf(MIXED);
  // a(0)와 c(7)는 (a + b) * c에 들어 있고 d + e(11~17)만 건너뛴다.
  assert.deepEqual(buildSkipPastOpsOfTriggers(table, MIXED, maskOf(0, 2)), { 11: 17 });
  // a(0)와 d(11)면 (a + b) * c와 d + e를 모두 다시 평가한다.
  assert.deepEqual(buildSkipPastOpsOfTriggers(table, MIXED, maskOf(0, 3)), {});
});

test("바뀐 trigger가 하나면 미리 만든 그 trigger의 표를 그대로 돌려준다", () => {
  const table = tableOf(MIXED);
  assert.equal(buildSkipPastOpsOfTriggers(table, MIXED, maskOf(2)), table.triggerNumberToSkipPastOps[2]);
});

test("같은 위치에서 끝 연산이 다르면 안쪽(작은) 끝 연산을 쓴다", () => {
  // ((a + b) + c) + d
  //   위치  0          3          6    7          10   11         14
  //         LOAD_VAR a LOAD_VAR b ADD  LOAD_VAR c ADD  LOAD_VAR d ADD
  // c가 바뀌면 { 0: 6 }, d가 바뀌면 { 0: 10 }이다. 둘이 함께 바뀌면 (a + b) + c는 c를 품어 다시 평가한다.
  const expr = bytes(v(0), v(1), EXPR_ADD, v(2), EXPR_ADD, v(3), EXPR_ADD);
  const table = tableOf(expr);
  assert.deepEqual(table.triggerNumberToSkipPastOps[2], { 0: 6 });
  assert.deepEqual(table.triggerNumberToSkipPastOps[3], { 0: 10 });
  assert.deepEqual(buildSkipPastOpsOfTriggers(table, expr, maskOf(2, 3)), { 0: 6 });
});

test("trigger 둘 이상의 모든 조합이 trigger별 표를 모두 건너뛰는 부분식만 남긴 것과 같다", () => {
  const table = tableOf(MIXED);
  const triggerCount = table.triggerNumberToInstrPoses.length;
  const intersect = (triggerNumbers: number[]) => {
    const result: Record<number, number> = {};
    for (const position of Object.keys(table.triggerNumberToSkipPastOps[triggerNumbers[0]])) {
      const ends = triggerNumbers.map((n) => table.triggerNumberToSkipPastOps[n][Number(position)]);
      if (ends.every((end) => end !== undefined)) {
        result[Number(position)] = Math.min(...ends);
      }
    }
    return result;
  };
  for (let mask = 1; mask < 1 << triggerCount; mask++) {
    const triggerNumbers = [...Array(triggerCount).keys()].filter((n) => mask & (1 << n));
    if (triggerNumbers.length < 2) {
      continue;
    }
    assert.deepEqual(
      buildSkipPastOpsOfTriggers(table, MIXED, mask),
      intersect(triggerNumbers),
      `trigger ${triggerNumbers}`,
    );
  }
});

// (v0 + v1 + ... + v(n-2)) * v(n-1) - trigger n개. 마지막 trigger가 바뀌면 합 전체를 건너뛴다.
const sumTimesLast = (triggerCount: number) => {
  const parts: (number | number[])[] = [v(0)];
  for (let offset = 1; offset < triggerCount - 1; offset++) {
    parts.push(v(offset), EXPR_ADD);
  }
  parts.push(v(triggerCount - 1), EXPR_MUL);
  return bytes(...parts);
};

test("trigger가 32개까지는 마지막 비트(31)까지 써서 표를 만든다", () => {
  const expr = sumTimesLast(32);
  const table = tableOf(expr);
  assert.equal(table.triggerNumberToInstrPoses.length, 32);
  // v0과 v31이 바뀌면 곱 전체를 다시 평가하고 건너뛸 부분식이 없다.
  assert.deepEqual(buildSkipPastOpsOfTriggers(table, expr, maskOf(0, 31)), {});
  // v31 하나만 바뀌면 합 전체(위치 0부터)를 건너뛴다.
  assert.deepEqual(Object.keys(buildSkipPastOpsOfTriggers(table, expr, maskOf(31))), ["0"]);
});

test("trigger가 32개를 넘는 식은 trigger 번호표만 만들고, 비트마스크로 담지 못하는 skipPastOps는 만들지 않는다", () => {
  const table = buildSkipTable(sumTimesLast(33));

  assert.equal(table.triggerNumberToInstrPoses.length, 33);
  assert.equal(table.instrPosToTriggerNumber[0], 0, "첫 읽기 명령이 trigger 0이다");
  assert.deepEqual(table.triggerNumberToSkipPastOps, []);
  assert.equal(table.mightSkip, false);
});

// 같은 식을 쓰는 인스턴스(@for 행마다 하나씩)가 바뀐 trigger 조합이 같으면 같은 표를 쓰도록 table에 담아 둔다.

test("같은 trigger 조합은 담아 둔 같은 표를 돌려준다", () => {
  const table = tableOf(MIXED);
  const first = buildSkipPastOpsOfTriggers(table, MIXED, maskOf(0, 2));
  assert.equal(buildSkipPastOpsOfTriggers(table, MIXED, maskOf(0, 2)), first);
  assert.notEqual(buildSkipPastOpsOfTriggers(table, MIXED, maskOf(0, 3)), first, "다른 조합은 다른 표");
  assert.equal(table.triggerMaskToSkipPastOps.size, 2);
});

test("trigger가 하나면 담아 두지 않고 trigger별 표를 쓴다", () => {
  const table = tableOf(MIXED);
  buildSkipPastOpsOfTriggers(table, MIXED, maskOf(2));
  assert.equal(table.triggerMaskToSkipPastOps.size, 0);
});

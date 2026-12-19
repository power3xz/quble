// lazy_page 픽스처를 preview에서 볼 때의 핸들러. "첫 행 지우기"(DEL)는 rows의 첫 행을 지우고, 켜기/끄기 버튼은
// 그 @if의 조건을 뒤집는다 - 꺼져 있던 lazy 컴포넌트는 켤 때 청크를 받는다(DevTools Network에서 보인다).
type TCtx = {
  props: Record<string, number>;
  get: (leafIndex: number) => unknown;
  set: (leafIndex: number, value: unknown) => void;
  removeAt: (array: number, index: number) => void;
};

const toggle = (name: string) => (_data: unknown, { props, get, set }: TCtx) => {
  set(props[name], !get(props[name]));
};

export const handlers = {
  DEL: (data: { rows: string[] }, ctx: TCtx) => {
    if (data.rows.length > 0) {
      ctx.removeAt(ctx.props.rows, 0);
    }
  },
  TOGGLE_SHOW: toggle("show"),
  TOGGLE_FRAMED: toggle("framed"),
  TOGGLE_HOSTED: toggle("hosted"),
};

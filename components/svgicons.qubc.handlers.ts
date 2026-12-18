export const handlers = {
  TOGGLE_LIKE: (data, { get, set, props }) => {
    set(props.liked, !get(props.liked));
  },
  DEC: (data, { get, set, props }) => {
    set(props.percent, Math.max(0, get(props.percent) - 10));
  },
  INC: (data, { get, set, props }) => {
    set(props.percent, Math.min(100, get(props.percent) + 10));
  },
};

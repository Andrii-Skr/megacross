export const MIN_ANSWER_LENGTH = 2;
export const MAX_ANSWER_LENGTH = 18;

export const TEMPLATE_ANSWER_LENGTHS = Array.from(
  { length: MAX_ANSWER_LENGTH - MIN_ANSWER_LENGTH + 1 },
  (_, index) => MIN_ANSWER_LENGTH + index,
);

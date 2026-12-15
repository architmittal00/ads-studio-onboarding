/** A question whose answer failed, was stopped or was killed has no answer row: left in, the next question is read as a continuation of it and gets ITS answer. Only questions followed by an answer stay. */
export function dropUnansweredQuestions(rows) {
  return rows.filter((r, i) => r.role !== "user" || rows[i + 1]?.role === "assistant");
}

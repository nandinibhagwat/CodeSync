// People in a room share positions as character offsets, so every browser has to count a line
// break the same way. Monaco defaults to "\r\n" on Windows and "\n" elsewhere, which would put
// an edit on line 4 in a different place for each of them.

const LF = 0; // monaco.editor.EndOfLineSequence.LF

// Rooms saved by earlier versions can contain "\r\n". Deleting the "\r" is safe when several
// people open such a room at once: Yjs merges deletions of the same character.
export function removeCarriageReturns(ytext) {
  const text = ytext.toString();

  ytext.doc.transact(() => {
    for (let i = text.length - 2; i >= 0; i -= 1) {
      if (text[i] === "\r" && text[i + 1] === "\n") ytext.delete(i, 1);
    }
  });
}

// Call before binding. The value is set first because setValue picks the line ending again.
export function loadWithLf(ytext, model) {
  removeCarriageReturns(ytext);
  model.setValue(ytext.toString());
  model.setEOL(LF);
}

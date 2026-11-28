// Small shared drawing primitives for the R4 + UMRS function catalogue deck.

function text(slide, value, options) {
  slide.addText(value, { isTextBox: true, margin: 0, ...options });
}

function box(slide, pptx, x, y, w, h, fill, line, radius = true, objectName = "card") {
  slide.addShape(radius ? pptx.ShapeType.roundRect : pptx.ShapeType.rect, {
    x, y, w, h,
    rectRadius: radius ? 0.07 : undefined,
    fill: { color: fill },
    line: { color: line, width: 0.8 },
    objectName,
  });
}

function pill(slide, pptx, x, y, w, h, value, fill, color, objectName = "status") {
  box(slide, pptx, x, y, w, h, fill, fill, true, objectName);
  text(slide, value, {
    x: x + 0.07, y: y + 0.035, w: w - 0.14, h: h - 0.07,
    fontSize: 10.4, bold: true, color, align: "center", valign: "mid",
    charSpacing: 0.25,
  });
}

function bullets(slide, items, x, y, w, h, C, options = {}) {
  const runs = [];
  for (let index = 0; index < items.length; index += 1) {
    runs.push({
      text: items[index],
      options: { bullet: true, breakLine: index < items.length - 1 },
    });
  }
  slide.addText(runs, {
    isTextBox: true, x, y, w, h, margin: 0.02,
    fontSize: options.fontSize || 14.2,
    color: options.color || C.text1,
    breakLine: false,
    paraSpaceAfter: options.paraSpaceAfter === undefined ? 8 : options.paraSpaceAfter,
    valign: "top",
    fit: "shrink",
  });
}

module.exports = { text, box, pill, bullets };

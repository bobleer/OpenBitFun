// Use Mermaid's own indentation and node-shape parser, then lay its tree out as editable objects.
import mermaid from 'mermaid';

export async function mindmapSkeletons(source, colors) {
  mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' });
  const parsed = await mermaid.mermaidAPI.getDiagramFromText(source);
  const root = parsed.db.getMindmap();
  if (!root) throw Error('Mind map needs a root node');
  const measure = document.createElement('canvas').getContext('2d');
  measure.font = '20px sans-serif';
  const dimensions = new Map();
  function measureTree(node) {
    const label = node.descr.replace(/<br\s*\/?\s*>/gi, '\n');
    const lines = label.split('\n');
    const width = Math.max(120, ...lines.map((line) => measure.measureText(line).width + 60));
    const height = Math.max(72, lines.length * 28 + 32);
    const children = node.children.map(measureTree);
    const span = Math.max(
      height,
      children.reduce((total, child) => total + child.span + 24, -24),
    );
    const rect = { label, width, height, span };
    dimensions.set(node, rect);
    return rect;
  }
  measureTree(root);
  const elements = [],
    arrows = [];
  function place(node, centerX, centerY, side, color) {
    const { label, width, height } = dimensions.get(node),
      tempId = 'mindmap-' + node.id;
    elements.push({
      type: node.type === 3 ? 'ellipse' : 'rectangle',
      tempId,
      x: centerX - width / 2,
      y: centerY - height / 2,
      width,
      height,
      roughness: 0,
      fillStyle: 'solid',
      backgroundColor: color,
      label: { text: label },
    });
    function branch(children, dir) {
      const total = children.reduce((sum, c) => sum + dimensions.get(c).span + 24, -24);
      let top = centerY - total / 2;
      for (const child of children) {
        const cell = dimensions.get(child),
          cy = top + cell.span / 2,
          cx = centerX + dir * (width / 2 + cell.width / 2 + 84);
        const childColor = node === root ? colors[root.children.indexOf(child) % colors.length] : color;
        place(child, cx, cy, dir, childColor);
        arrows.push({
          type: 'arrow',
          x: centerX,
          y: centerY,
          endArrowhead: null,
          startBinding: { elementId: tempId, fixedPoint: [dir === 1 ? 1 : 0, 0.5] },
          endBinding: { elementId: 'mindmap-' + child.id, fixedPoint: [dir === 1 ? 0 : 1, 0.5] },
        });
        top += cell.span + 24;
      }
    }
    if (node === root) {
      branch(
        node.children.filter((_, i) => i % 2 === 0),
        1,
      );
      branch(
        node.children.filter((_, i) => i % 2 === 1),
        -1,
      );
    } else branch(node.children, side);
  }
  place(root, 0, 0, 1, colors[0]);
  return [...elements, ...arrows];
}

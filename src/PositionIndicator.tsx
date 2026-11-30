import { forwardRef, useImperativeHandle, useState } from 'react';

export interface PositionIndicatorHandle {
  update: (line: number, column?: number) => void;
}

// Scroll reports can arrive every frame. Only this small label needs to render
// when the line changes; the workspace and editor keep their existing tree.
export const PositionIndicator = forwardRef<PositionIndicatorHandle, { onLocate: () => void }>(function PositionIndicator({ onLocate }, ref) {
  const [position, setPosition] = useState({ line: 1, column: 1 });
  useImperativeHandle(ref, () => ({ update: (line, column = 1) => setPosition(previous =>
    previous.line === line && previous.column === column ? previous : { line, column }) }), []);
  return <button className="status-item" title="定位符号" onClick={onLocate}>Ln {position.line}, Col {position.column}</button>;
});

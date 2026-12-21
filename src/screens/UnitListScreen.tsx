import React from 'react';
import type { Book, Unit } from '../models';

interface Props {
  book: Book;
  onSelectUnit: (unit: Unit) => void;
  onBack: () => void;
}

export default function UnitListScreen({ book, onSelectUnit, onBack }: Props) {
  return (
    <div className="screen">
      <div className="topbar">
        <button className="back-btn" onClick={onBack}>←</button>
        <div className="topbar-title">
          <div className="topbar-name">{book.name}</div>
          <div className="topbar-sub">{book.levelName} · {book.units.length} 个单元</div>
        </div>
      </div>
      <div className="list" style={{ padding: '16px', paddingTop: '8px' }}>
        {book.units.map(unit => (
          <div
            key={unit.id}
            className="card unit-card"
            onClick={() => onSelectUnit(unit)}
          >
            <div className="unit-info">
              <div className="unit-name">{unit.name}</div>
              <div className="unit-count">{unit.words.length} 个单词</div>
            </div>
            <span className="play-icon">▶</span>
          </div>
        ))}
      </div>
    </div>
  );
}

import React from 'react';
import type { Book } from '../models';
import { BUILT_IN_BOOKS } from '../wordlists';

const BOOK_COLORS = ['#FF6B35', '#2E9E6B', '#4A90D9', '#9B59B6', '#E74C3C', '#F39C12'];

interface Props {
  onSelectBook: (book: Book) => void;
}

export default function BookListScreen({ onSelectBook }: Props) {
  const books = BUILT_IN_BOOKS;

  return (
    <div className="screen">
      <div className="header">
        <div className="header-title">英语随身听</div>
        <div className="header-sub">选择词书开始学习</div>
      </div>
      <div className="list">
        {books.map((book, i) => {
          const color = BOOK_COLORS[i % BOOK_COLORS.length];
          const totalWords = book.units.reduce((sum, u) => sum + u.words.length, 0);
          return (
            <div
              key={book.id}
              className="card book-card"
              style={{ borderLeftColor: color }}
              onClick={() => onSelectBook(book)}
            >
              <span className="book-badge" style={{ backgroundColor: color, fontSize: 11 }}>
                {book.level}
              </span>
              <div className="book-info">
                <div className="book-name">{book.name}</div>
                <div className="book-level">{book.levelName}</div>
                <div className="book-desc">{book.description}</div>
                <div className="book-desc">{book.units.length} 个单元 · {totalWords} 个单词</div>
              </div>
              <span className="arrow">›</span>
            </div>
          );
        })}
        <div className="card setting-card" style={{ marginTop: 8, cursor: 'default' }}>
          <div className="setting-label" style={{ fontSize: 14 }}>使用说明</div>
          <div className="setting-desc" style={{ marginTop: 6, marginBottom: 0, lineHeight: 1.8 }}>
            · 点击词书 → 选择单元即可循环播放，支持锁屏/切后台听音<br />
            · 播放器上方可调英/中朗读次数与语速，点单词或例句可收藏、写注释<br />
            · 词单、收藏、注释、学习时长均保存在本机；需要手机/电脑互通时点底部的 ☁ 同步
          </div>
        </div>
      </div>
    </div>
  );
}

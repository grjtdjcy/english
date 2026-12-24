import React, { useState, useEffect } from 'react';
import type { FavoriteFolder, FavoriteWord } from '../models';
import { useAppState } from '../AppContext';
import * as storage from '../db';

const FOLDER_COLORS = ['#FF6B35', '#4A90D9', '#3CB371', '#9B59B6', '#E74C3C', '#F39C12'];
const PAGE_SIZE = 30;

interface Props {
  /** 当前选中的文件夹（提升到 App 保存，返回本页时不丢失） */
  selectedFolderId: string | null;
  onSelectFolder: (id: string | null) => void;
  /** 播放某个文件夹的单词；folderId 用于给播放会话一个唯一 id（null = 未分类） */
  onPlayFavorites: (words: FavoriteWord[], startIndex?: number, folderId?: string | null) => void;
  /** 进入当前文件夹的 Anki 式记忆复习 */
  onStartReview: (folderId: string | null) => void;
}

export default function FavoritesScreen({ selectedFolderId, onSelectFolder, onPlayFavorites, onStartReview }: Props) {
  const { favorites, folders, refresh } = useAppState();
  const [showFolderModal, setShowFolderModal] = useState(false);
  const [showMoveModal, setShowMoveModal] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [movingIds, setMovingIds] = useState<string[]>([]);
  const [isManaging, setIsManaging] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [page, setPage] = useState(0);

  const filtered = selectedFolderId === null
    ? favorites.filter(f => !f.folderId)
    : favorites.filter(f => f.folderId === selectedFolderId);

  // 切换文件夹/未分类时回到第一页
  useEffect(() => { setPage(0); }, [selectedFolderId]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pagedWords = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const handleRemove = async (id: string) => {
    await storage.removeFavorite(id);
    try { navigator.vibrate(30); } catch {}
    refresh();
  };

  // ── 批量管理 ──
  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const isAllSelected = filtered.length > 0 && filtered.every(f => selectedIds.has(f.id));
  const selectAll = () => setSelectedIds(isAllSelected ? new Set() : new Set(filtered.map(f => f.id)));
  // 仅对当前页的单词全选/取消，其他页已选中的保持不变
  const isPageAllSelected = pagedWords.length > 0 && pagedWords.every(f => selectedIds.has(f.id));
  const selectPage = () => setSelectedIds(prev => {
    const next = new Set(prev);
    if (isPageAllSelected) pagedWords.forEach(f => next.delete(f.id));
    else pagedWords.forEach(f => next.add(f.id));
    return next;
  });
  const clearSelection = () => { setSelectedIds(new Set()); setIsManaging(false); };
  const handleBatchRemove = async () => {
    if (selectedIds.size === 0) return;
    if (!confirm(`确定删除选中的 ${selectedIds.size} 个单词？`)) return;
    await Promise.all(Array.from(selectedIds).map(id => storage.removeFavorite(id)));
    clearSelection();
    refresh();
  };
  const handleBatchMove = () => {
    if (selectedIds.size === 0) return;
    setMovingIds(Array.from(selectedIds));
    setShowMoveModal(true);
  };

  const handleCreateFolder = async () => {
    if (!newFolderName.trim()) return;
    await storage.createFolder(newFolderName.trim(), FOLDER_COLORS[folders.length % FOLDER_COLORS.length]);
    setNewFolderName('');
    setShowFolderModal(false);
    refresh();
  };

  const handleDeleteFolder = (folder: FavoriteFolder) => {
    if (!confirm(`删除文件夹"${folder.name}"？其中的单词会移回未分类。`)) return;
    storage.deleteFolder(folder.id).then(() => {
      if (selectedFolderId === folder.id) onSelectFolder(null);
      refresh();
    });
  };

  const handleMove = (id: string) => {
    setMovingIds([id]);
    setShowMoveModal(true);
  };

  const handleSelectFolder = async (folderId: string | null) => {
    if (movingIds.length === 0) return;
    await Promise.all(movingIds.map(id => storage.moveFavoriteToFolder(id, folderId)));
    setMovingIds([]);
    setShowMoveModal(false);
    clearSelection();
    refresh();
  };

  return (
    <div className="screen">
      <div className="top-section">
        <h1 className="title-light">我的收藏</h1>
        <div className="tool-row">
          <button className="tool-btn" onClick={() => setShowFolderModal(true)}>+ 新建文件夹</button>
          <button
            className="tool-btn review-entry-btn"
            onClick={() => onStartReview(selectedFolderId)}
            disabled={filtered.length === 0}
            title="按 Anki 方式记忆复习当前文件夹的收藏单词"
          >记忆复习</button>
          {!isManaging ? (
            <button className="tool-btn" onClick={() => { setSelectedIds(new Set()); setIsManaging(true); }}>批量管理</button>
          ) : (
            <button className="tool-btn" onClick={clearSelection}>完成</button>
          )}
        </div>
      </div>

      {/* 文件夹标签 — 每个带独立播放按钮 */}
      <div className="folder-tabs">
        {/* 未分类 — 始终有播放按钮 */}
        {(() => {
          const uncat = favorites.filter(f => !f.folderId);
          return (
            <button
              className={`folder-tab ${selectedFolderId === null ? 'active' : ''}`}
              onClick={() => onSelectFolder(null)}
            >
              未分类
              {uncat.length > 0 && (
                <span
                  className="folder-play-btn"
                  onClick={(e) => { e.stopPropagation(); onPlayFavorites(uncat, 0, null); }}
                  title={`播放未分类(${uncat.length}词)`}
                >▶</span>
              )}
            </button>
          );
        })()}
        {folders.map(f => {
          const fwords = favorites.filter(fv => fv.folderId === f.id);
          return (
            <button
              key={f.id}
              className={`folder-tab ${selectedFolderId === f.id ? 'active' : ''}`}
              onClick={() => onSelectFolder(f.id)}
            >
              <span className="folder-dot" style={{ backgroundColor: f.color }} />
              {f.name}
              {fwords.length > 0 && (
                <span
                  className="folder-play-btn"
                  onClick={(e) => { e.stopPropagation(); onPlayFavorites(fwords, 0, f.id); }}
                  title={`播放${f.name}(${fwords.length}词)`}
                >▶</span>
              )}
              <span
                style={{ marginLeft: 4, fontSize: 11, cursor: 'pointer', opacity: 0.5 }}
                onClick={(e) => { e.stopPropagation(); handleDeleteFolder(f); }}
                title="删除文件夹"
              >✕</span>
            </button>
          );
        })}
      </div>

      {isManaging && (
        <div className="batch-bar">
          <button className="batch-btn" onClick={selectPage}>{isPageAllSelected ? '取消本页' : '全选本页'}</button>
          <button className="batch-btn" onClick={selectAll}>{isAllSelected ? '取消全选' : '全选全部'}</button>
          <span className="batch-count">已选 {selectedIds.size} 项</span>
          <button className="batch-btn batch-btn-danger" onClick={handleBatchRemove} disabled={selectedIds.size === 0}>删除</button>
          <button className="batch-btn" onClick={handleBatchMove} disabled={selectedIds.size === 0}>移动到</button>
        </div>
      )}

      {favorites.length === 0 || filtered.length === 0 ? (
        <div style={{ textAlign: 'center', padding: 60, color: '#BBB', fontSize: 15 }}>
          {favorites.length === 0
            ? '点击听力页单词旁的 ♡ 即可收藏'
            : '此文件夹暂无单词'}
        </div>
      ) : (
        <div className="fav-list-scroll">
          {pagedWords.map((fav, i) => {
            const checked = selectedIds.has(fav.id);
            return (
              <div
                key={fav.id}
                className={`card fav-item ${isManaging ? 'fav-item-managing' : ''}`}
                onClick={isManaging ? () => toggleSelect(fav.id) : () => onPlayFavorites(filtered, safePage * PAGE_SIZE + i, selectedFolderId)}
              >
                {isManaging && (
                  <span className={`fav-check ${checked ? 'fav-check-on' : ''}`}>
                    {checked ? '✓' : ''}
                  </span>
                )}
                <div className="fav-word-info">
                  <div className="fav-word">{fav.word}{fav.phonetic && <span className="fav-phonetic-hint">/{fav.phonetic}/</span>}</div>
                  <div className="fav-meaning">{fav.meaning}{fav.pos ? ` 【${fav.pos}】` : ''}</div>
                  {fav.ja && (
                    <div className="fav-ja">日 {fav.ja}{fav.jaKana ? `（${fav.jaKana}）` : ''}</div>
                  )}
                  <div className="fav-source">
                    {fav.bookName} · {fav.unitName}
                    {fav.srs ? (
                      fav.srs.interval > 0
                        ? (fav.srs.due <= Date.now()
                          ? ' · 已到复习时间'
                          : ` · 下次 ${Math.ceil((fav.srs.due - Date.now()) / 86400000)} 天后`)
                        : ' · 待复习'
                    ) : ''}
                  </div>
                </div>
                {!isManaging && (
                  <div className="fav-actions">
                    <button className="fav-act-btn" onClick={(e) => { e.stopPropagation(); handleMove(fav.id); }} title="移动到">📁</button>
                    <button className="fav-act-btn" style={{ color: '#FF5252' }} onClick={(e) => { e.stopPropagation(); handleRemove(fav.id); }} title="取消收藏">♥</button>
                  </div>
                )}
              </div>
            );
          })}
          {totalPages > 1 && (
            <div className="fav-pagination">
              <button className="fav-page-btn" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>上一页</button>
              <span className="fav-page-info">第 {safePage + 1} / {totalPages} 页</span>
              <button className="fav-page-btn" disabled={safePage >= totalPages - 1} onClick={() => setPage(safePage + 1)}>下一页</button>
            </div>
          )}
        </div>
      )}

      {/* 新建文件夹弹窗 */}
      {showFolderModal && (
        <div className="modal-overlay" onClick={() => setShowFolderModal(false)}>
          <div className="modal-box" onClick={e => e.stopPropagation()}>
            <h3 className="modal-title">新建文件夹</h3>
            <input
              className="modal-input"
              placeholder="输入文件夹名称"
              value={newFolderName}
              onChange={e => setNewFolderName(e.target.value)}
              autoFocus
            />
            <div className="modal-btns">
              <button className="btn-cancel" onClick={() => { setShowFolderModal(false); setNewFolderName(''); }}>取消</button>
              <button className="btn-confirm" onClick={handleCreateFolder}>创建</button>
            </div>
          </div>
        </div>
      )}

      {/* 移动到文件夹弹窗 */}
      {showMoveModal && (
        <div className="modal-overlay" onClick={() => { setShowMoveModal(false); setMovingIds([]); }}>
          <div className="modal-box" onClick={e => e.stopPropagation()}>
            <h3 className="modal-title">移动到{movingIds.length > 1 ? `（${movingIds.length} 项）` : ''}</h3>
            <button className="folder-option" onClick={() => handleSelectFolder(null)}>未分类</button>
            {folders.map(f => (
              <button key={f.id} className="folder-option" onClick={() => handleSelectFolder(f.id)}>
                <span className="folder-dot" style={{ backgroundColor: f.color }} />
                {f.name}
              </button>
            ))}
            <div className="modal-btns" style={{ marginTop: 12 }}>
              <button className="btn-cancel" onClick={() => { setShowMoveModal(false); setMovingIds([]); }}>取消</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

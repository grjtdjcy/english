# -*- coding: utf-8 -*-
"""把从 AnkiWeb 下载的 .apkg 牌组转成应用词书 JSON。
用法: python scripts/build-anki-wordlists.py
数据源（data-src/_anki/）：
  657511105.apkg  TOEFL 托福绿宝书 乱序版
  75315103.apkg   2024红宝书考研词汇（必考词+基础词+超纲词）
  44166065.apkg   新托业词汇本领书（第三版）
"""
import os, re, json, html, sqlite3, zipfile, tempfile, shutil, sys, collections, random

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'data-src', '_anki')
OUT = os.path.join(ROOT, 'src', 'assets', 'wordlists')
os.makedirs(OUT, exist_ok=True)

CJK_RE = re.compile(r'[\u4e00-\u9fff]')

# 乱序种子：固定值保证每次重建得到同样的乱序结果
SHUFFLE_SEED = 20261222


def shuffle_units_in_place(units, rng):
    """同一等级内所有词打乱后，按原各单元词数切回（单元 id/名称/数量不变）。"""
    sizes = [len(u['words']) for u in units]
    pool = [w for u in units for w in u['words']]
    rng.shuffle(pool)
    pos = 0
    for u, size in zip(units, sizes):
        u['words'] = pool[pos:pos + size]
        pos += size
    return units


def clean_text(s):
    if not s:
        return ''
    s = re.sub(r'<br\s*/?>', '\n', str(s), flags=re.I)
    s = re.sub(r'</(?:div|p|li|h2|h3|tr|section)>', '\n', s, flags=re.I)
    s = re.sub(r'<[^>]+>', '', s)
    s = html.unescape(s).replace('\u00a0', ' ').replace('\u200b', '')
    lines = [re.sub(r'[ \t]+', ' ', l).strip() for l in s.split('\n')]
    return ' '.join(l for l in lines if l).strip()


def clean_pos(s):
    s = clean_text(s).replace('.', '').replace(' ', '')
    s = s.replace('//', '/').strip('/')
    return s


def clean_phonetic(s):
    s = clean_text(s)
    s = s.strip().strip('/[]')
    s = re.sub(r'^(?:US|UK)\s*[:：]?\s*', '', s, flags=re.I)
    s = s.replace("'", 'ˈ').strip().strip('/')
    s = re.sub(r'\s+', ' ', s)
    # 去掉残留的空括号
    s = re.sub(r'\(\s*\)', '', s)
    return s.strip()


def load_apkg(fn):
    """返回 note dict 列表（按 note id 升序），字段名 -> 值"""
    path = os.path.join(SRC, fn)
    z = zipfile.ZipFile(path)
    names = z.namelist()
    target = 'collection.anki21' if 'collection.anki21' in names else 'collection.anki2'
    td = tempfile.mkdtemp(prefix='an_')
    try:
        z.extract(target, td)
        con = sqlite3.connect(os.path.join(td, target))
        cur = con.cursor()
        row = cur.execute('select * from col').fetchone()
        cn = [d[0] for d in cur.description]
        models = json.loads(row[cn.index('models')])
        decks = json.loads(row[cn.index('decks')])
        notes = []
        for nid, mid, flds, tags in cur.execute('select id,mid,flds,tags from notes order by id'):
            m = models[str(mid)]
            fns = [f['name'] for f in m['flds']]
            vals = flds.split('\x1f')
            d = {k: (vals[i] if i < len(vals) else '') for i, k in enumerate(fns)}
            d['_id'] = nid
            d['_tags'] = tags
            notes.append(d)
        con.close()
        return notes, decks
    finally:
        shutil.rmtree(td, ignore_errors=True)


def parse_examples_by_br(en_raw, zh_raw, limit=2):
    ens = [clean_text(x) for x in re.split(r'<br\s*/?>', en_raw or '', flags=re.I)]
    zhs = [clean_text(x) for x in re.split(r'<br\s*/?>', zh_raw or '', flags=re.I)]
    out = []
    for i, en in enumerate(ens):
        if not en:
            continue
        zh = zhs[i] if i < len(zhs) else ''
        out.append({'en': en, 'zh': zh})
        if len(out) >= limit:
            break
    return out


def split_en_zh(s):
    """把 'English sentence.中文翻译' 拆成两半（第一个汉字处切分）"""
    m = CJK_RE.search(s)
    if not m:
        return s.strip(), ''
    return s[:m.start()].strip(), s[m.start():].strip()


# ═══════════════════════════════════════════════════════════
# 1) TOEFL 托福绿宝书 乱序版 (657511105)
# ═══════════════════════════════════════════════════════════
TOEFL_POS = ['n', 'v', 'vt', 'vi', 'a', 'adj', 'ad', 'adv', 'prep', 'conj', 'pron', 'num', 'int']
TOEFL_POS_RE = r'(?:' + '|'.join(TOEFL_POS) + r')\.'


def parse_toefl_definition(defn):
    s = clean_text(defn)
    syns = []

    def repl(m):
        inner = m.group(1).strip(' ＊*')
        if inner and not CJK_RE.search(inner):
            syns.append(inner)
            return ''
        return m.group(0)

    s = re.sub(r'[（(]([^（）()]*)[）)]', repl, s)
    pos_tokens = re.findall(TOEFL_POS_RE, s)
    pos = []
    for p in pos_tokens:
        p = p.rstrip('.')
        if p not in pos:
            pos.append(p)
    s = re.sub(r'^' + TOEFL_POS_RE + r'\s*', '', s)
    s = re.sub(TOEFL_POS_RE + r'\s*', '；', s)
    s = re.sub(r'\s+', ' ', s).strip(' ；;')
    # 清理标点并合并重复分号
    s = re.sub(r'\s*；\s*', '；', s)
    s = re.sub(r'；+', '；', s).strip('；')
    return s, '/'.join(pos), '；'.join(dict.fromkeys(syns))


def build_toefl(notes):
    units_map = collections.OrderedDict()
    for n in notes:
        word = clean_text(n.get('word'))
        if not word:
            continue
        definition = n.get('definition', '')
        meaning, pos, syn = parse_toefl_definition(definition)
        if not meaning:
            continue
        w = {
            'word': word,
            'phonetic': clean_phonetic(n.get('pos')),
            'meaning': meaning,
            'pos': pos,
        }
        ex = parse_examples_by_br(n.get('example_en'), n.get('example_zh'), 2)
        if ex:
            w['examples'] = ex
        memo = []
        if syn:
            memo.append('近义：' + syn)
        if (n.get('mnemonic') or '').strip():
            memo.append('助记：' + clean_text(n.get('mnemonic')))
        if (n.get('collocation') or '').strip():
            memo.append('搭配：' + clean_text(n.get('collocation')))
        if (n.get('derivative') or '').strip():
            memo.append('派生：' + clean_text(n.get('derivative')))
        if (n.get('reference') or '').strip():
            memo.append('形近/相关：' + clean_text(n.get('reference')))
        if memo:
            w['notes'] = memo
        raw_unit = clean_text(n.get('word_list')) or 'Word List 1'
        m = re.search(r'(\d+)', raw_unit)
        no = int(m.group(1)) if m else 1
        key = no
        units_map.setdefault(key, []).append(w)

    units = []
    for no in sorted(units_map):
        units.append({
            'id': f'toefl_wl_{no:02d}',
            'name': f'Word List {no}',
            'words': units_map[no],
        })
    total = sum(len(u['words']) for u in units)
    return {
        'id': 'toefl',
        'name': '托福绿宝书',
        'level': '托福',
        'levelName': '托福词汇 · 绿宝书（乱序版）',
        'description': f'新东方托福词汇词根+联想记忆法（绿宝书·乱序版），含音标、释义、例句、助记、搭配与派生（共 {total} 词，分 {len(units)} 个 Word List）',
        'units': units,
    }


# ═══════════════════════════════════════════════════════════
# 2) 考研红宝书 (75315103)
# ═══════════════════════════════════════════════════════════
def parse_kaoyan_meaning(html_s):
    blocks = re.findall(r'<div>\s*<span>(.*?)</span>\s*<span>(.*?)</span>\s*</div>', html_s or '', re.S)
    meanings, poss = [], []
    for pos, body in blocks:
        pos = clean_text(pos)
        parts = re.findall(r'<b[^>]*>(.*?)</b>', body, re.S)
        if not parts:
            parts = [body]
        txt = '；'.join(t for t in (clean_text(p) for p in parts) if t)
        txt = re.sub(r'；+', '；', txt)
        if pos and pos not in poss:
            poss.append(pos)
        if txt:
            meanings.append(txt)
    if meanings:
        return '；'.join(meanings), clean_pos('/'.join(poss))
    # fallback
    fallback = clean_text(html_s)
    return fallback, ''


def parse_kaoyan_examples_from_book(raw, word=''):
    exs = []
    for m in re.finditer(r"<span class=['\"]example_c['\"]>(.*?)</span>", raw or '', re.S):
        t = clean_text(m.group(1))
        if not t:
            continue
        en, zh = split_en_zh(t)
        if word and '~' in en:
            en = en.replace('~', word)
        if word and '~' in zh:
            zh = zh.replace('~', word)
        exs.append({'en': en, 'zh': zh})
        if len(exs) >= 2:
            break
    return exs


def parse_kaoyan_phrases(raw):
    out = []
    for m in re.finditer(r"<div>\s*<span>(.*?)</span>\s*<span>(.*?)</span>\s*</div>", raw or '', re.S):
        a = clean_text(m.group(1))
        b = clean_text(m.group(2))
        if a and b:
            item = f'{a} {b}'
            if item not in out:
                out.append(item)
    return out


def parse_kaoyan_roots(raw):
    out = []
    for m in re.finditer(r"<div class=['\"]word[^'\"]*['\"]>\s*<a[^>]*>(.*?)</a>\s*<p>(.*?)</p>", raw or '', re.S):
        a = clean_text(m.group(1))
        b = clean_text(m.group(2))
        if a and b:
            item = f'{a} {b}'
            if item not in out:
                out.append(item)
    return out


def parse_kaoyan_first_zhenti(raw):
    if not raw:
        return None
    blocks = raw.split('<div class="stc">')
    if len(blocks) < 2:
        return None
    # 从后面的真题里挑一条没有选项/完型标号的干净句子
    for blk in blocks[1:4]:
        blk = blk.split('<div class="stc">')[0]
        if 'en_option' in blk or '<bl>' in blk:
            continue
        men = re.search(r'<div class="en">(.*?)</div>', blk, re.S)
        mcn = re.search(r'<div class="cn">(.*?)</div>', blk, re.S)
        if not men:
            continue
        en = clean_text(re.sub(r'<bl>.*?</bl>', '', men.group(1), flags=re.S))
        zh = clean_text(mcn.group(1)) if mcn else ''
        if en and zh and len(en) < 260:
            return {'en': en, 'zh': zh}
    return None


def build_kaoyan(notes):
    groups = collections.OrderedDict()
    for n in notes:
        if '所在组' not in n:
            continue
        word = clean_text(n.get('word') or n.get('正面'))
        if not word:
            continue
        meaning, pos = parse_kaoyan_meaning(n.get('释义', ''))
        if not meaning:
            continue
        phonetic = clean_phonetic(n.get('US') or n.get('UK') or '')
        book_html = n.get('原书', '')
        examples = parse_kaoyan_examples_from_book(book_html, word)
        w = {'word': word, 'phonetic': phonetic, 'meaning': meaning, 'pos': pos}
        if examples:
            w['examples'] = examples
        memo = []
        memo_h = re.search(r"<div class=['\"]mne_h['\"]>(.*?)</div>", n.get('助记', '') or '', re.S)
        if memo_h:
            t = clean_text(memo_h.group(1))
            if t:
                memo.append('助记：' + t)
        phrases = parse_kaoyan_phrases(n.get('词组', ''))
        if phrases:
            memo.append('词组：' + '；'.join(phrases[:4]))
        roots = parse_kaoyan_roots(n.get('词根词缀', ''))
        if roots:
            memo.append('词根：' + '；'.join(roots[:3]))
        if not memo_h:
            # 没有助记时用词源首条补充
            ms = re.search(r'<h2><a>(.*?)</a>(.*?)</h2>\s*<p>(.*?)</p>', n.get('词源', '') or '', re.S)
            if ms:
                t = clean_text(ms.group(3))
                if t:
                    memo.append('词源：' + t)
        syns = []
        for sm in re.finditer(r"<span class=['\"]syn_c['\"]>(.*?)</span>", book_html, re.S):
            t = clean_text(sm.group(1))
            if t and t not in syns:
                syns.append(t)
        if syns:
            memo.append('近义：' + '，'.join(syns[:3]))
        zt = parse_kaoyan_first_zhenti(n.get('真题例句', ''))
        if zt:
            en_t = zt['en']
            zh_t = zt['zh']
            if len(en_t) > 180:
                en_t = en_t[:180].rstrip() + '…'
            if len(zh_t) > 110:
                zh_t = zh_t[:110].rstrip() + '…'
            memo.append('真题：' + en_t)
            if zh_t:
                memo.append('译文：' + zh_t)
        if memo:
            w['notes'] = memo
        grp = clean_text(n.get('所在组'))
        try:
            seq = int(clean_text(n.get('序号')) or 0)
        except ValueError:
            seq = 0
        groups.setdefault(grp, []).append((seq, w))

    # 单元排序：必考词 1-26、基础词 1-31、超纲词 A-Z
    def unit_sort_key(name):
        if name.startswith('必考词'):
            order = 0
        elif name.startswith('基础词'):
            order = 1
        else:
            order = 2
        m = re.search(r'(\d+)', name)
        num = int(m.group(1)) if m else 0
        tail = name.split()[-1] if name.split() else ''
        return (order, num, tail)

    units = []
    for grp in sorted(groups, key=unit_sort_key):
        items = sorted(groups[grp], key=lambda x: x[0])
        words = [w for _, w in items]
        prefix = {'必考词': 'kaoyan_bk', '基础词': 'kaoyan_jc'}.get(grp.split()[0], 'kaoyan_cg')
        m = re.search(r'(\d+)', grp)
        suffix = f'{int(m.group(1)):02d}' if m else (grp.split()[-1] if grp.split() else 'x')
        units.append({'id': f'{prefix}_{suffix}', 'name': grp, 'words': words})

    # 乱序：三个等级（必考词/基础词/超纲词）分别保持不变，只在等级内部打乱；
    # 每个等级打乱后按原各单元词数切回原单元。超纲词原本按字母分单元，乱序后字母不再对应，
    # 统一改名为「超纲词 Unit 01..N」。
    cg_no = 0
    for u in units:
        if u['id'].startswith('kaoyan_cg_'):
            cg_no += 1
            u['id'] = f'kaoyan_cg_{cg_no:02d}'
            u['name'] = f'超纲词 Unit {cg_no:02d}'
    rng = random.Random(SHUFFLE_SEED)
    levels = []
    cur_level = None
    for u in units:
        lv = u['name'].split()[0]
        if lv != cur_level:
            levels.append([])
            cur_level = lv
        levels[-1].append(u)
    units = []
    for lv_units in levels:
        units.extend(shuffle_units_in_place(lv_units, rng))

    total = sum(len(u['words']) for u in units)
    return {
        'id': 'hongbaoshu',
        'name': '考研红宝书',
        'level': '考研',
        'levelName': '考研英语词汇 · 红宝书（2024）',
        'description': f'2024 考研英语红宝书（必考词 + 基础词 + 超纲词，各等级内部乱序），含音标、释义、例句、助记、词组、词根与真题（共 {total} 词，分 {len(units)} 个单元）',
        'units': units,
    }


# ═══════════════════════════════════════════════════════════
# 3) 托业 新托业词汇本领书（第三版）(44166065)
# ═══════════════════════════════════════════════════════════
def parse_toeic(front, back):
    word = clean_text(re.search(r'<h1>(.*?)</h1>', front or '', re.S).group(1)) if re.search(r'<h1>(.*?)</h1>', front or '', re.S) else clean_text(re.split(r'<br', front or '')[0])
    m_uk = re.search(r'UK:/s*/([^/<]+?)/', front or '')
    m_us = re.search(r'US:/s*/([^/<]+?)/', front or '')
    bare = re.search(r'/([^/<]+?)/', front or '')
    phonetic = clean_phonetic((m_us.group(1) if m_us else '') or (m_uk.group(1) if m_uk else '') or (bare.group(1) if bare else ''))
    pos = ''
    m = re.match(r'\s*<b>([^<]+)</b>', back or '')
    if m:
        pos = clean_pos(m.group(1))
    m = re.search(r'<b>English:</b>(.*?)<b>中文:</b>', back or '', re.S)
    en_def = clean_text(m.group(1)) if m else ''
    m = re.search(r'<b>中文:</b>(.*?)<b>Example:</b>', back or '', re.S)
    zh = clean_text(m.group(1)) if m else ''
    if not zh:
        # fallback：去掉标签取中文部分
        txt = clean_text(back or '')
        m2 = re.search(r'中文[:：]\s*(.*?)(?:Example[:：]|$)', txt, re.S)
        zh = (m2.group(1) if m2 else txt).strip()
    ex_en, ex_zh = '', ''
    ex_part = (back or '').split('<b>Example:</b>')[-1] if '<b>Example:</b>' in (back or '') else ''
    if ex_part:
        mi = re.search(r'<i>(.*?)</i>', ex_part, re.S)
        if mi:
            ex_zh = clean_text(mi.group(1))
            ex_part = ex_part[:mi.start()] + ex_part[mi.end():]
        ex_en = clean_text(ex_part)
    return word, phonetic, pos, en_def, zh, ex_en, ex_zh


def build_toeic(notes):
    words = []
    seen = set()
    bad = 0
    for n in notes:
        front = n.get('正面', '')
        back = n.get('背面', '')
        word, phonetic, pos, en_def, zh, ex_en, ex_zh = parse_toeic(front, back)
        if not word or not zh:
            bad += 1
            continue
        key = word.lower()
        if key in seen:
            continue
        seen.add(key)
        w = {'word': word, 'phonetic': phonetic, 'meaning': zh, 'pos': pos}
        if ex_en:
            w['examples'] = [{'en': ex_en, 'zh': ex_zh}]
        if en_def:
            w['notes'] = ['英文释义：' + en_def]
        words.append(w)
    # 乱序后再按 60 词一单元切分
    random.Random(SHUFFLE_SEED).shuffle(words)
    UNIT = 60
    units = []
    for i in range(0, len(words), UNIT):
        chunk = words[i:i + UNIT]
        units.append({
            'id': f'toeic_u{i // UNIT + 1:02d}',
            'name': f'第{i // UNIT + 1}单元',
            'words': chunk,
        })
    return {
        'id': 'toeic',
        'name': '托业词汇',
        'level': '托业',
        'levelName': '托业词汇 · 本领书（第三版）',
        'description': f'新托业词汇本领书（第三版），乱序编排，含音标、词性、中英释义与例句（共 {len(words)} 词，分 {len(units)} 个单元）',
        'units': units,
    }, bad


def write_book(book, label):
    out = os.path.join(OUT, book['id'] + '.json')
    total = sum(len(u['words']) for u in book['units'])
    with_notes = sum(1 for u in book['units'] for w in u['words'] if w.get('notes'))
    with_ex = sum(1 for u in book['units'] for w in u['words'] if w.get('examples'))
    with_ph = sum(1 for u in book['units'] for w in u['words'] if w.get('phonetic'))
    txt = json.dumps(book, ensure_ascii=False, separators=(',', ':'))
    with open(out, 'w', encoding='utf-8') as f:
        f.write(txt)
    print(f'{label}: {total} 词 / {len(book["units"])} 单元 | 音标 {with_ph} | 例句 {with_ex} | 注释 {with_notes} | {len(txt.encode("utf-8"))/1024:.0f} KB -> {os.path.relpath(out, ROOT)}')
    return total


def main():
    which = sys.argv[1:] or ['toefl', 'kaoyan', 'toeic']
    if 'toefl' in which:
        notes, _ = load_apkg('657511105.apkg')
        book = build_toefl(notes)
        write_book(book, '托福绿宝书')
    if 'kaoyan' in which:
        notes, _ = load_apkg('75315103.apkg')
        book = build_kaoyan(notes)
        write_book(book, '考研红宝书')
    if 'toeic' in which:
        notes, _ = load_apkg('44166065.apkg')
        book, bad = build_toeic(notes)
        write_book(book, f'托业本领书（跳过异常 {bad} 条）')


if __name__ == '__main__':
    main()

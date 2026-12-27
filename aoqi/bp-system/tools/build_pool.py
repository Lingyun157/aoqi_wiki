#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从奥奇传说本地资源中提取「灵初时代」精灵，生成 BP 系统可用的角色池与图标资产。

数据来源（全部为项目内已有文件，不联网）：
  - output/config/pet/petdictionarydata.json
  - output/config/racetype_config.json
  - output/config/jobtype_config.json
  - output/config/battleconfig/skill_desc_config.json
  - aoqi-agent/frontend/assets/peticons/*.webp
  - output/peticon/**/peticon*.png

输出：
  bp-system/data/characters.json     正式角色池（去旧版、按名字去重）
  bp-system/data/characters_all.json 完整条目（含旧版/重复形态，带标记）
  bp-system/data/pool.js            供静态预览页直接引用的数据
  bp-system/assets/icons/*           256×256 高清方形头像（优先由 assets/portraits 裁切生成）
"""

import json
import os
import re
import shutil
import subprocess
import sys
from collections import defaultdict

# 本地 ffmpeg：优先 PATH，其次 D 盘固定安装（确保不占用 C 盘）
FFMPEG = os.environ.get('FFMPEG') or shutil.which('ffmpeg') or r'D:\ffmpeg\ffmpeg-8.0.1-essentials_build\bin\ffmpeg.exe'
if not os.path.isfile(FFMPEG):
    FFMPEG = ''

HERE = os.path.dirname(os.path.abspath(__file__))
BP_ROOT = os.path.dirname(HERE)
ROOT = os.path.dirname(BP_ROOT)

ERA_PREFIXES = ('灵初',)
OLD_MARK_RE = re.compile(r'[（(]旧[）)]\s*$')


def load_json(path):
    with open(path, 'r', encoding='utf-8-sig') as f:
        return json.load(f)


def clean_text(text):
    if not text:
        return ''
    text = str(text).replace('<br>', '\n').replace('<br/>', '\n')
    text = re.sub(r'\$c\d?', '', text)
    text = text.replace('c$', '')
    text = text.replace('#pet#', '自身')
    text = re.sub(r'#V\d+#', 'X', text)
    text = text.replace('ARG', 'X')
    text = re.sub(r'<[^>]+>', '', text)
    return re.sub(r'[ \t]+', ' ', text).strip()


def skill_from(raw, default_type):
    """技能描述形如：技能名|描述|代码"""
    if not raw:
        return None
    parts = str(raw).split('|')
    name = parts[0].strip() if parts else ''
    desc = clean_text(parts[1]) if len(parts) > 1 else ''
    if not name and not desc:
        return None
    return {'type': default_type, 'name': name, 'description': desc}


def parse_element(raw, race_map):
    """主属性取第一个能映射的属性 ID；副属性保留原始串。"""
    raw = str(raw or '')
    parts = [p.strip() for p in raw.split('-') if p.strip()]
    names = [race_map.get(p) for p in parts]
    names = [n for n in names if n]
    return {
        'raw': raw,
        'main': names[0] if names else (parts[0] if parts else '未知'),
        'all': names,
    }


# 配置里被写成"备用N"、但游戏内实为正式职业的 ID（物理/魔法成对出现）
JOB_NAME_FIX = {
    '17': '赋能师', '18': '赋能师',
    '19': '元素师', '20': '元素师',
    '29': '超级英雄',  # 备用6 = 物理超级英雄；39 = 魔法超级英雄
}


def job_name(job_id, job_map):
    """职业 ID → 展示名，去掉物理/魔法前缀，过滤无意义备用项。"""
    if job_id in JOB_NAME_FIX:
        return JOB_NAME_FIX[job_id]
    name = re.sub(r'^(物理|魔法)', '', job_map.get(job_id, ''))
    if name in ('备用1', '备用2', '备用3', '备用4', '备用6', '备用7', '世界BOSS', '神职BOSS'):
        return ''
    return name


def parse_job(raw, job_map):
    """主职业：取首段有效职业 ID。

    索引 9 形如 "29-21"（超级英雄+神速）、"39,36-32"（超级英雄+召唤师+神攻），
    格式为「主职业-基础职业」，首段才是官网展示的职业，末段是基础属性职业。
    """
    text = str(raw or '')
    if not text:
        return ''
    for job_id in re.findall(r'\d+', text):
        name = job_name(job_id, job_map)
        if name:
            return name
    return ''


# 特殊职业：索引 9 的前缀段，BP 中单独作为筛选 Tab
SPECIAL_JOBS = {
    '26': '召唤师', '36': '召唤师',
    '28': '通灵师', '38': '通灵师',
    '29': '超级英雄', '39': '超级英雄',  # 物理/魔法超级英雄
}


def parse_special_jobs(raw):
    """从职业组合中提取特殊职业（可多段，如 39,36-32 同时是超级英雄+召唤师）。"""
    result = []
    for job_id in re.findall(r'\d+', str(raw or '')):
        name = SPECIAL_JOBS.get(job_id)
        if name and name not in result:
            result.append(name)
    return result


# 官网图标库缺失、改用 BWIKI 高清立绘补充的精灵（图标已放入 assets/icons/）
MANUAL_ICON_IDS = {7722, 7740, 7745, 7748, 7752, 7758, 9998}


def make_hd_icon(portrait_path, dst_path):
    """从 200×476 竖版半身像裁出顶部正方形脸部区域，放大为 256×256 高清 WebP 头像。"""
    if not FFMPEG:
        return False
    cmd = [
        FFMPEG, '-y', '-loglevel', 'error', '-i', portrait_path,
        '-vf', r'crop=iw:min(iw\,ih):0:0,scale=256:256:flags=lanczos',
        '-c:v', 'libwebp', '-quality', '92', dst_path
    ]
    res = subprocess.run(cmd, capture_output=True)
    return res.returncode == 0 and os.path.isfile(dst_path) and os.path.getsize(dst_path) > 0


def find_icon(race_id):
    """返回 (绝对源路径, 相对 BP 目录的文件名)；找不到返回 (None, None)。"""
    # BWIKI 补充图标：源在 assets/manual_icons（独立于每次重建会清空的 assets/icons）
    if race_id in MANUAL_ICON_IDS:
        manual = os.path.join(BP_ROOT, 'assets', 'manual_icons', f'{race_id}.webp')
        if os.path.isfile(manual):
            return manual, f'{race_id}.webp'
    webp = os.path.join(ROOT, 'aoqi-agent', 'frontend', 'assets', 'peticons',
                        f'{race_id}.webp')
    if os.path.isfile(webp):
        return webp, f'{race_id}.webp'
    for sub in ('large', 'static', 'fang', 'fight', 'rectangle', 'background'):
        png = os.path.join(ROOT, 'output', 'peticon', sub, f'peticon{race_id}.png')
        if os.path.isfile(png):
            return png, f'{race_id}.png'
    action = os.path.join(ROOT, 'output', 'battleaction', f'action{race_id}.png')
    if os.path.isfile(action):
        return action, f'{race_id}.png'
    return None, None


def main():
    pet_dict = load_json(os.path.join(ROOT, 'output', 'config', 'pet', 'petdictionarydata.json'))
    race_cfg = load_json(os.path.join(ROOT, 'output', 'config', 'racetype_config.json'))
    skill_desc = load_json(os.path.join(ROOT, 'output', 'config', 'battleconfig', 'skill_desc_config.json'))
    job_cfg = load_json(os.path.join(ROOT, 'output', 'config', 'jobtype_config.json'))

    race_map = {str(r['id']): r['nm'] for r in race_cfg.get('race_type', [])}
    job_map = {str(j['id']): j['nm'] for j in job_cfg.get('job_type', [])}

    all_entries = []
    for key, v in pet_dict.items():
        if not str(key).isdigit() or int(key) >= 10000:
            continue
        if not isinstance(v, list) or len(v) < 2:
            continue
        name = str(v[1])
        m = re.match(r'^\[(灵初)\]', name)
        if not m:
            continue
        era = m.group(1)
        is_old = bool(OLD_MARK_RE.search(name))
        race_id = int(key)

        element = parse_element(v[8] if len(v) > 8 else '', race_map)
        # 索引 9 是职业 ID（含复合形态），不是副属性；副属性沿用空值，另存 job 字段
        job_raw = v[9] if len(v) > 9 else ''
        job = parse_job(job_raw, job_map)
        special_jobs = parse_special_jobs(job_raw)
        sub_element = {'raw': '', 'main': '', 'all': []}

        def sid(idx):
            val = v[idx] if len(v) > idx else 0
            return str(val) if isinstance(val, (int, str)) and val else ''

        skills = []
        for idx, typ in ((sid(14), '普攻'), (sid(15), '超杀'), (sid(46), '天命技')):
            item = skill_from(skill_desc.get(idx, ''), typ)
            if item:
                skills.append(item)

        tags_raw = str(v[65] if len(v) > 65 and v[65] else '')
        tags = [t for t in tags_raw.split('#') if t]

        src, icon_name = find_icon(race_id)
        # 同池全部为灵初，去掉冗余的时代前缀与旧版标记，得到纯净展示名
        short_name = OLD_MARK_RE.sub('', m.group(0)).strip()
        short_name = name[len(m.group(0)):].strip() or short_name
        entry = {
            'id': race_id,
            'name': name,
            'displayName': short_name,
            'era': era,
            'isOld': is_old,
            'element': element['main'],
            'elementRaw': element['raw'],
            'subElement': sub_element['main'] if sub_element['main'] != '未知' else '',
            'job': job,
            'specialJobs': special_jobs,
            'jobRaw': str(job_raw) if job_raw else '',
            'position': str(v[39]) if len(v) > 39 and v[39] else '',
            'rarity': str(v[53]) if len(v) > 53 and v[53] else '',
            'roleText': clean_text(v[38] if len(v) > 38 else ''),
            'description': clean_text(v[6] if len(v) > 6 else ''),
            'tags': tags,
            'skills': skills,
            'hasIcon': bool(icon_name),
            'icon': icon_name,
        }
        all_entries.append((entry, src))

    all_entries.sort(key=lambda x: x[0]['id'])

    # 去重：排除旧版；同名保留最大 ID 作为正式条目，其余记为 altIds
    buckets = defaultdict(list)
    for entry, _ in all_entries:
        if entry['isOld']:
            continue
        buckets[entry['name']].append(entry)

    pool = []
    for name, items in buckets.items():
        items.sort(key=lambda e: e['id'])
        canonical = dict(items[-1])
        canonical['altIds'] = [e['id'] for e in items[:-1]]
        pool.append(canonical)
    pool.sort(key=lambda e: e['id'])

    icons_dir = os.path.join(BP_ROOT, 'assets', 'icons')
    data_dir = os.path.join(BP_ROOT, 'data')
    os.makedirs(icons_dir, exist_ok=True)
    os.makedirs(data_dir, exist_ok=True)

    # 每次重建图标目录，避免角色池收窄后残留上一轮的无用图标占用空间
    for fname in os.listdir(icons_dir):
        fpath = os.path.join(icons_dir, fname)
        if os.path.isfile(fpath) and fname.lower().endswith(('.webp', '.png')):
            os.remove(fpath)

    portraits_dir = os.path.join(BP_ROOT, 'assets', 'portraits')
    copied = 0
    hd_from_portrait = 0
    for entry, src in all_entries:
        rid = entry['id']
        icon_name = f'{rid}.webp'
        dst = os.path.join(icons_dir, icon_name)
        portrait = os.path.join(portraits_dir, icon_name)
        if os.path.isfile(portrait) and make_hd_icon(portrait, dst):
            entry['icon'] = icon_name
            entry['hasIcon'] = True
            hd_from_portrait += 1
            copied += 1
        elif src and entry['icon']:
            dst = os.path.join(icons_dir, entry['icon'])
            if not os.path.isfile(dst):
                shutil.copy2(src, dst)
            copied += 1

    # 同步最终图标字段到去重后的正式池（canonical 是早先的浅拷贝）
    icon_map = {e['id']: (e['icon'], e['hasIcon']) for e, _ in all_entries}
    for entry in pool:
        entry['icon'], entry['hasIcon'] = icon_map[entry['id']]

    with open(os.path.join(data_dir, 'characters_all.json'), 'w', encoding='utf-8') as f:
        json.dump([e for e, _ in all_entries], f, ensure_ascii=False, indent=2)
    with open(os.path.join(data_dir, 'characters.json'), 'w', encoding='utf-8') as f:
        json.dump(pool, f, ensure_ascii=False, indent=2)

    meta = {
        'total': len(pool),
        'rawTotal': len(all_entries),
        'byEra': {era: sum(1 for e in pool if e['era'] == era) for era in ERA_PREFIXES},
        'withIcon': sum(1 for e in pool if e['hasIcon']),
        'iconCopied': copied,
        'hdFromPortrait': hd_from_portrait,
    }
    with open(os.path.join(data_dir, 'pool.js'), 'w', encoding='utf-8') as f:
        f.write('window.BP_POOL = ')
        json.dump({'meta': meta, 'characters': pool}, f, ensure_ascii=False, separators=(',', ':'))
        f.write(';\n')

    # 用数据指纹作为版本号，浏览器缓存自动失效（避免改数据后界面仍是旧的）
    import hashlib
    stamp = hashlib.md5(json.dumps(pool, ensure_ascii=False).encode('utf-8')).hexdigest()[:8]
    for page in ('director.html', 'player.html', 'live.html'):
        html_path = os.path.join(BP_ROOT, 'bp', page)
        if not os.path.isfile(html_path):
            continue
        with open(html_path, encoding='utf-8') as f:
            html = f.read()
        # 统一为单一版本号；兼容已经带 ?v= 或重复拼接的历史文件
        new_html = re.sub(r'(data/pool\.js)(?:\?v=[0-9a-f]+)*',
                          lambda m: m.group(1) + '?v=' + stamp, html)
        if new_html != html:
            with open(html_path, 'w', encoding='utf-8') as f:
                f.write(new_html)

    print(json.dumps(meta, ensure_ascii=False, indent=2))
    print('输出目录:', BP_ROOT)


if __name__ == '__main__':
    sys.exit(main())

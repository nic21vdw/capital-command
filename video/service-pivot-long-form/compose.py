import json, os, subprocess, sys, statistics, re

KIT = os.path.dirname(os.path.abspath(__file__))
BASE = sys.argv[1] if len(sys.argv) > 1 else r'C:\Users\nic21\Videos\service pivot long form'
VERSION = sys.argv[2] if len(sys.argv) > 2 else 'v1'
BITES = os.path.join(BASE, 'bites')
WORK = os.path.join(BASE, 'build ' + VERSION)
REVIEW = os.path.join(BASE, 'review ' + VERSION)
os.makedirs(WORK, exist_ok=True)
os.makedirs(REVIEW, exist_ok=True)

FPS = 30
PAD_IN, PAD_OUT, FADE = 0.08, 0.15, 0.015

edl = json.load(open(os.path.join(KIT, 'edl.json'), encoding='utf-8'))
words_raw = json.load(open(os.path.join(BITES, 'words.json'), encoding='utf-8'))


def entry(bite):
    if isinstance(words_raw, dict):
        e = words_raw.get(bite)
        if e is None:
            for v in words_raw.values():
                if isinstance(v, dict) and v.get('id') == bite:
                    e = v
        return e
    for v in words_raw:
        if v.get('id') == bite:
            return v
    return None


def run(args, capture=False):
    r = subprocess.run(args, capture_output=True, text=True, encoding='utf-8', errors='replace')
    if r.returncode != 0:
        sys.stderr.write(r.stderr[-3000:])
        raise SystemExit('ffmpeg failed: ' + ' '.join(args[:6]))
    return r.stderr if capture else None


def probe_dur(path):
    r = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
                       capture_output=True, text=True)
    return float(r.stdout.strip())


def snap(bite, a, b, ov=None):
    ov = ov or {}
    e = entry(bite)
    ss = float(e['sourceStart'])
    ws = e.get('words') or []
    la, lb = a - ss, b - ss
    bite_len = probe_dur(os.path.join(BITES, bite + '.mp4'))
    na, nb = la, lb
    first = [i for i, w in enumerate(ws) if abs(w['start'] - la) <= 0.35]
    if first:
        i = min(first, key=lambda k: abs(ws[k]['start'] - la))
        prev_end = ws[i - 1]['end'] + 0.02 if i > 0 else 0.0
        na = max(prev_end, ws[i]['start'] - PAD_IN)
    last = [i for i, w in enumerate(ws) if abs(w['end'] - lb) <= 0.35]
    if last:
        i = min(last, key=lambda k: abs(ws[k]['end'] - lb))
        next_start = ws[i + 1]['start'] - 0.02 if i + 1 < len(ws) else bite_len
        nb = min(next_start, ws[i]['end'] + PAD_OUT)
    if ov.get('skip_words'):
        inside = [w for w in ws if w['start'] >= na - 0.05 and w['end'] <= nb + 0.05]
        k = ov['skip_words']
        if len(inside) > k:
            na = max(inside[k - 1]['end'] + 0.02, inside[k]['start'] - PAD_IN)
    if 'in_bite' in ov:
        na = ov['in_bite']
    if 'out_bite' in ov:
        nb = ov['out_bite']
    nb += ov.get('out_extra', 0.0)
    na = max(0.0, na)
    nb = min(bite_len - 0.01, nb)
    spoken = ' '.join(w['word'].strip() for w in ws if w['start'] >= na - 0.05 and w['end'] <= nb + 0.05)
    return round(na, 3), round(nb, 3), ss, spoken


def loudness(path):
    err = run(['ffmpeg', '-hide_banner', '-i', path, '-vn', '-af',
               'loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json', '-f', 'null', '-'], capture=True)
    j = json.loads(err[err.rindex('{'):err.rindex('}') + 1])
    return j


VCHAIN = 'setpts=PTS-STARTPTS,scale=1920:1080:flags=lanczos,fps=30,format=yuv420p,setsar=1'


def render_segment(s, pickup_lufs=None):
    out = os.path.join(WORK, 'seg_%s.mkv' % s['id'])
    real = not s['bite'].startswith('PICKUP')
    inputs, vf = [], []
    if real:
        na, nb, ss, spoken = snap(s['bite'], s['src_in'], s['src_out'], s.get('ov'))
        dur = round((nb - na) * FPS) / FPS
        nb = na + dur
        inputs += ['-ss', '%.3f' % na, '-t', '%.3f' % (dur + 0.5), '-i', os.path.join(BITES, s['bite'] + '.mp4')]
        s['cut'] = dict(src_in=ss + na, src_out=ss + nb, spoken=spoken)
    else:
        dur = round(s['dur'] * FPS) / FPS
        s['cut'] = dict(src_in=None, src_out=None, spoken='TEMP scratch voice')
    s['final_dur'] = round(dur, 3)
    pics = s['pics']
    labels = []
    for k, p in enumerate(pics):
        p0 = p[0]
        p1 = p[1] if (p[1] is not None and k < len(pics) - 1) else dur
        if p[2] == 'cam':
            vf.append('[0:v]trim=start=%.3f:end=%.3f,%s[v%d]' % (p0, p1, VCHAIN, k))
        else:
            idx = len([x for x in inputs if x == '-i'])
            inputs += ['-i', os.path.join(KIT, 'clips', 'g%s_%d.mp4' % (s['id'], k))]
            vf.append('[%d:v]trim=start=0:end=%.3f,%s[v%d]' % (idx, p1 - p0, VCHAIN, k))
        labels.append('[v%d]' % k)
    vf.append('%sconcat=n=%d:v=1:a=0[v]' % (''.join(labels), len(labels)))
    fades = 'afade=t=in:d=%.3f,afade=t=out:st=%.3f:d=%.3f' % (FADE, dur - FADE, FADE)
    if real:
        gain = ',volume=%.2fdB' % s['ov']['gain_db'] if s.get('ov', {}).get('gain_db') else ''
        vf.append('[0:a]atrim=0:%.3f,asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo%s,%s[a]' % (dur, gain, fades))
    else:
        n_in = len([x for x in inputs if x == '-i'])
        parts = []
        for j, (fname, at) in enumerate(s.get('audio') or []):
            inputs += ['-i', os.path.join(KIT, 'audio', fname)]
            ms = int(at * 1000)
            parts.append('[%d:a]aresample=48000,aformat=channel_layouts=stereo,adelay=%d|%d[p%d]' % (n_in + j, ms, ms, j))
        inputs += ['-f', 'lavfi', '-t', '%.3f' % dur, '-i', 'anullsrc=r=48000:cl=stereo']
        sil = n_in + len(s.get('audio') or [])
        vf += parts
        mix = ''.join('[p%d]' % j for j in range(len(parts))) + '[%d:a]' % sil
        norm = ',loudnorm=I=%.1f:TP=-1.5:LRA=11' % pickup_lufs if pickup_lufs else ''
        vf.append('%samix=inputs=%d:normalize=0:duration=longest%s,aresample=48000,atrim=0:%.3f,asetpts=PTS-STARTPTS,%s[a]'
                  % (mix, len(parts) + 1, norm, dur, fades))
    run(['ffmpeg', '-y', '-hide_banner', '-loglevel', 'error'] + inputs +
        ['-filter_complex', ';'.join(vf), '-map', '[v]', '-map', '[a]', '-frames:v', str(int(round(dur * FPS))),
         '-c:v', 'libx264', '-preset', 'medium', '-crf', '14', '-r', '30',
         '-c:a', 'pcm_s16le', '-ar', '48000', out])
    return out


segs = edl
real_files = []
for s in segs:
    if not s['bite'].startswith('PICKUP'):
        real_files.append(render_segment(s))
        print('rendered', s['id'], s['bite'], s['final_dur'])

lufs = [float(loudness(f)['input_i']) for f in real_files]
nic_lufs = statistics.median([x for x in lufs if x > -70])
print('median Nic segment loudness', nic_lufs)
for s in segs:
    if s['bite'].startswith('PICKUP'):
        render_segment(s, pickup_lufs=nic_lufs)
        print('rendered', s['id'], s['bite'], s['final_dur'])

lst = os.path.join(WORK, 'concat.txt')
with open(lst, 'w', encoding='utf-8') as f:
    for s in segs:
        f.write("file '%s'\n" % os.path.join(WORK, 'seg_%s.mkv' % s['id']).replace('\\', '/'))
joined = os.path.join(WORK, 'joined.mkv')
run(['ffmpeg', '-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', lst, '-c', 'copy', joined])

m = loudness(joined)
ln = ('loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=%s:measured_TP=%s:measured_LRA=%s:measured_thresh=%s:offset=%s:linear=true'
      % (m['input_i'], m['input_tp'], m['input_lra'], m['input_thresh'], m['target_offset']))
name = 'service pivot long form %s' % VERSION
final = os.path.join(BASE, name + '.mp4')
total = probe_dur(joined)
run(['ffmpeg', '-y', '-hide_banner', '-loglevel', 'error', '-i', joined,
     '-vf', 'fade=t=out:st=%.3f:d=0.6:color=0xF4F8FC' % (total - 0.6),
     '-af', ln + ',aresample=48000,afade=t=out:st=%.3f:d=0.5' % (total - 0.5),
     '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
     '-c:a', 'aac', '-b:a', '320k', '-ar', '48000', final])
small = os.path.join(BASE, name + ' small.mp4')
run(['ffmpeg', '-y', '-hide_banner', '-loglevel', 'error', '-i', final, '-vf', 'scale=1280:720:flags=lanczos',
     '-c:v', 'libx264', '-preset', 'slow', '-crf', '26', '-movflags', '+faststart', '-c:a', 'aac', '-b:a', '160k', small])
check = loudness(final)


def tc(x):
    m_, s_ = divmod(x, 60)
    return '%d:%04.1f' % (m_, s_)


def stc(x):
    if x is None:
        return '-'
    h, r = divmod(x, 3600)
    m_, s_ = divmod(r, 60)
    return '%02d:%02d:%04.1f' % (h, m_, s_)


t = 0.0
rows = []
for s in segs:
    pic = ' + '.join((p[3].get('clip', 'cam') if p[2] == 'gfx' else 'camera') for p in s['pics'])
    rows.append('| %s | %s | %s | %s-%s | %s | %s |' % (
        tc(t), s['id'], s['bite'], stc(s['cut']['src_in']), stc(s['cut']['src_out']), pic,
        (s['cut']['spoken'] or '').replace('|', '/')[:160]))
    s['final_start'] = round(t, 3)
    t += s['final_dur']
with open(os.path.join(BASE, 'timeline %s.md' % VERSION), 'w', encoding='utf-8') as f:
    f.write('# Service pivot long form %s\n\nPrivate preview. Not uploaded or scheduled. Source: Day 107 stream.\n\n' % VERSION)
    f.write('Runtime %s. Loudness %s LUFS, true peak %s dBTP.\n\n' % (tc(t), check['input_i'], check['input_tp']))
    f.write('Segments 14, 18 and 25 carry TEMP scratch AI voice where Nic\'s pickups go.\n\n')
    f.write('| Out | Seg | Bite | Source in-out | Picture | Words |\n|---|---|---|---|---|---|\n')
    f.write('\n'.join(rows) + '\n')

for s in segs:
    a = s['final_start']
    b = a + s['final_dur']
    for tag, x in (('in', a + 0.15), ('out', b - 0.15)):
        run(['ffmpeg', '-y', '-hide_banner', '-loglevel', 'error', '-ss', '%.3f' % x, '-i', final, '-frames:v', '1',
             '-vf', 'scale=640:-1', os.path.join(REVIEW, 'seg%s_%s.jpg' % (s['id'], tag))])
run(['ffmpeg', '-y', '-hide_banner', '-loglevel', 'error', '-i', final, '-vf',
     'fps=1/4,scale=480:-1,tile=6x11', '-frames:v', '1', os.path.join(REVIEW, 'contact every 4s.jpg')])
json.dump(segs, open(os.path.join(WORK, 'edl_final.json'), 'w', encoding='utf-8'), indent=1)
print('DONE', final, 'runtime', round(t, 2), 'LUFS', check['input_i'], 'TP', check['input_tp'])

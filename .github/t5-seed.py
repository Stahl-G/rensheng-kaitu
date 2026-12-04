from collections import Counter, defaultdict
from datetime import date, timedelta
from pathlib import Path
import hashlib, json, shutil, subprocess, os, sys

bench = Path(sys.argv[1]).resolve()
repo = Path.cwd()
seed = bench / "seed"
home = bench / "seed-builder-home"
home.mkdir(exist_ok=True)
env = {"PATH": os.environ["PATH"], "HOME": str(home), "LANG": "C.UTF-8", "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull}
if os.name == "nt":
    env.update({k: os.environ[k] for k in ("SystemRoot", "TEMP", "TMP") if k in os.environ})
    env.update(USERPROFILE=str(home), APPDATA=str(home), LOCALAPPDATA=str(home))
start = date(2023, 12, 3)
days = 1096
last = start + timedelta(days=days-1)
assert last == date(2026,12,2)
if seed.exists():
    raise SystemExit("refusing to overwrite existing seed")
shutil.copytree(repo / "templates/kaitu", seed)
files = {}
counts = Counter()
tables = defaultdict(list)
def day(i):
    return (start + timedelta(days=i)).isoformat()
def save(rel, content):
    path = seed / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8", newline="\n")
    files[rel] = path.stat().st_size
def j(data):
    return json.dumps(data, ensure_ascii=False, separators=(",",":"))
def doc(fm, title, body):
    return "---\n"+"".join(f"{key}: {j(value)}\n" for key,value in fm.items())+"---\n# "+title+"\n\n"+body+"\n"
def ulid(ts_millis, index):
    chars = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
    n=(ts_millis << 80) | index
    return "".join(chars[(n >> offset) & 31] for offset in range(125, -1, -5))
serial = 0
def record(label, directory, d, data):
    global serial
    serial += 1
    dd=day(d)
    ts=dd+"T12:00:00+08:00"
    epoch_days=(start+timedelta(days=d)-date(1970,1,1)).days
    oid=ulid((epoch_days*24+4)*3600*1000,serial)
    row={"id":oid,"ts":ts,"by":"user",**data}
    tables[directory+"/"+dd[:7]+".jsonl"].append(j(row))
    counts[label]+=1
for i in range(days):
    dd=day(i)
    record("health", "health/data/activity",i,dict(date=dd,source="synthetic",steps=3000+i%7000))
    record("health", "health/data/metrics",i,dict(kind="weight",value=60+i%7, unit="kg",source="synthetic"))
    record("health", "health/data/meals",i,dict(meal="午",items=[dict(name="合成食材",grams=80)],kcal=350,protein_g=15,source="synthetic"))
    record("health", "health/data/sleep",i,dict(start=dd+"T00:00:00+08:00",end=dd+"T07:00:00+08:00",duration_min=420,source="synthetic"))
    if i%2==0:
        record("health","health/data/workouts",i,dict(exercise="合成历史慢跑",modality="cardio",duration_min=25))
    for n in range(30):
        record("finance", "finance/data/transaction",i,dict(account="fixture",amount=f"-{1+n}.50",currency="CNY",category="expense",counterparty="合成商家",description="合成记账",source="synthetic",source_transaction_id=f"f-{i}-{n}",related_ids=[],reconciliation="ok"))
    for n in range(4):
        record("news","feed/data/news",i,dict(title=f"合成简报 {i}-{n}",url=f"http://127.0.0.1/news/{i}/{n}",source="synthetic",via="rss",status="new"))
    for n in range(2):
        record("events","calendar/data/events",i,dict(start=dd+f"T{n+10}:00:00+08:00",end=dd+f"T{n+10}:30:00+08:00",title=f"合成日程 {i}-{n}",calendar="synthetic",source="synthetic"))
        record("tasks","me/data/tasks",i,dict(title=f"合成待办 {i}-{n}",status="done"))
for n in range(80):
    record("tasks","me/data/tasks",days-1,dict(title=f"合成开放待办 {n}",status="open"))
for n in range(157):
    record("project_metrics","projects/data/metrics",n*7,dict(project=f"project-{n%20}",kind="words",value=100+n))
for n in range(37):
    i=(days-1)*n//36
    record("directions","explore/data/directions",i,dict(title=f"合成方向 {n}",motivation="测试",hypothesis="合成假设",status="suggested",favorite=False))
    record("experiences","explore/data/experiences",i,dict(place=dict(name="合成地点",precision="unknown"),event_type="other",fact_status="user_reported",time_precision="day",start=day(i),source="synthetic"))
for path, rows in tables.items():
    save(path, "\n".join(rows)+"\n")
for n in range(2000):
    dd=day((days-1)*n//1999)
    name=f"合成记忆 {n}"
    kind="person" if n%7==0 else "fact"
    save(f"memory/item-{n:04}.md",doc(dict(type=kind,name=name,text=f"合成事实 {n}",created=dd,updated=dd),name,"用于隔离工作区的合成记忆。"))
    counts["memories"]+=1
for n in range(500):
    dd=day((days-1)*n//499)
    save(f"handoffs/{dd}-fixture.md",doc(dict(at=dd+"T12:00:00+08:00",agent="fixture"),f"合成交接 {n}","完成合成日程。"))
    counts["handoffs"]+=1
for n in range(400):
    dd=day((days-1)*n//399)
    save(f"inbox/notes/{dd}/fixture-{n}.md",f"# 合成笔记 {n}\n\n合成收件箱笔记。\n")
    counts["inbox"]+=1
for area,count in [("projects",20),("learning",80)]:
    for n in range(count):
        slug=("project" if area=="projects" else "topic")+f"-{n}"
        title=f"合成{area} {n}"
        save(f"{area}/{slug}/STATUS.md",doc(dict(title=title,kind="work" if area=="projects" else "learning",stage="active",updated=day(days-1)+"T12:00:00+08:00",next=[]),title,"合成内容。"))
        save(f"{area}/{slug}/notes.md",f"# {title}\n\n练习笔记。\n")
        if area=="projects":
            save(f"{area}/{slug}/log.md",f"# 日志\n\n完成合成任务 {n}。\n")
        counts[area]+=1
for n in range(36):
    save(f"decisions/fixture-{n}.md",f"# 合成决策 {n}\n\n合成决策正文。\n")
    counts["decisions"]+=1
for n in range(158):
    dd=day((days-1)*n//157)
    save(f"reviews/daily/{dd}.md",f"# {dd} 合成复盘\n\n完成合成任务。\n")
    counts["reviews"]+=1
for path in ["me/reports","health/data/labs","health/files","feed/digests","reviews/weekly","reviews/monthly","chats","inbox/agents","handoffs/daily","handoffs/archive","inbox/health",".kaitu/cache"]:
    (seed/path).mkdir(parents=True,exist_ok=True)
settings={"version":1,"modules":sorted(p.parent.name for p in seed.glob("*/module.json")),"created":day(0)+"T12:00:00+08:00","sources":{}}
(seed/".kaitu/config.json").write_text(j(settings)+"\n", encoding="utf-8", newline="\n")
(seed/".kaitu/secrets.json").write_text("{}\n", encoding="utf-8", newline="\n")
(seed/".kaitu/secrets.json").chmod(0o600)
hist=seed/".kaitu/history.git"
history_source=(repo/"packages/core/src/history.ts").read_text(encoding="utf-8")
(seed/".gitignore").write_text(history_source.split("export const GITIGNORE = `",1)[1].split("`;",1)[0])
def git(*args):
    return subprocess.check_output(["git","--git-dir",str(hist),"--work-tree",str(seed),*args],cwd=seed,env=env,text=True).strip()
git("init","-q","-b","main")
git("config","core.autocrlf","false")
(hist/"kaitu-internal-history").write_text("kaitu\n")
git("add","--all")
env.update(GIT_AUTHOR_DATE=day(days-1)+"T12:00:00+08:00",GIT_COMMITTER_DATE=day(days-1)+"T12:00:00+08:00")
git("-c","user.name=Fixture","-c","user.email=fixture@localhost","-c","commit.gpgsign=false","commit","-qm","Synthetic three-year workspace")
h=hashlib.sha256()
for rel in sorted(tables):
    h.update(rel.encode()+b"\0"+(seed/rel).read_bytes()+b"\0")
out={"kind":"substitute per batch7 D category counts; different fixture hash","counts":counts,"start":day(0),"end":day(days-1),"generated_files":len(files),"generated_bytes":sum(files.values()),"jsonl_sha256_path_nul_bytes_nul":h.hexdigest(),"seed_head":git("rev-parse","HEAD")}
(bench/"seed-manifest.json").write_text(json.dumps(out,ensure_ascii=False,indent=2)+"\n")
print(json.dumps(out,ensure_ascii=False))

"""Copy the design systems we use from design.how's source into src/systems, fitted to sit beside our CSS.

    python3 -I scripts/vendor-systems.py <a checkout of the design.how repository>

It copies only the components in WANT and what they import, renames the Tailwind names that clash with
ours (bg-accent becomes bg-x-accent, text-sm becomes text-1sm), swaps the paid fonts for free ones, and
keeps our own files in each folder: kit.tsx, icons.tsx, app.css. Copied files are overwritten, so put a
change here or in app.css, never in them.
"""
import os,re,shutil,sys
SRC=os.path.join(os.path.abspath(sys.argv[1]),"src")
OUT=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),"src","systems")
WANT={"glaze":"button card panel badge segmented-control tabs select input textarea field checkbox switch alert popover tooltip dialog dropdown-menu kbd skeleton status",
"quartz":"button card panel badge segmented-control tabs select input textarea field checkbox switch alert popover tooltip dialog dropdown-menu kbd skeleton status",
"sodium":"button frame tag segmented-control tabs select input textarea field checkbox switch alert popover tooltip dialog dropdown-menu kbd skeleton status",
"lime":"button card badge segmented tabs select input textarea field checkbox switch popover tooltip dialog alert-dialog dropdown-menu list progress skeleton status"}
def res(base,rel):
    p=os.path.normpath(os.path.join(os.path.dirname(base),rel))
    for e in(".tsx",".ts","/index.tsx","/index.ts",".css"):
        if os.path.isfile(p+e): return p+e
ext={}
for s,w in WANT.items():
    r=f"{SRC}/systems/{s}"; todo=[f"{r}/ui/{c}.tsx" for c in w.split()]+[f"{r}/icon.tsx"]
    for p in("portal.ts","portal.tsx","utils.ts"):
        if os.path.isfile(f"{r}/lib/{p}"): todo.append(f"{r}/lib/{p}")
    seen=set()
    while todo:
        f=todo.pop()
        if f in seen: continue
        assert os.path.isfile(f),f; seen.add(f); t=open(f).read()
        for m in re.findall(r"""(?:from|import)\s+['"]([^'"]+)['"]""",t):
            if m.startswith("."):
                x=res(f,m); assert x,(f,m); todo.append(x)
            elif not m.startswith("react") : ext.setdefault(m if not m.startswith("@fortawesome") else "@fortawesome/*",set()).add(s)
    keep={k:open(f"{OUT}/{s}/{k}").read() for k in("kit.tsx","icons.tsx","table.css","app.css") if os.path.isfile(f"{OUT}/{s}/{k}")}
    if os.path.isdir(f"{OUT}/{s}"): shutil.rmtree(f"{OUT}/{s}")
    for f in sorted(seen)+[f"{r}/{c}.css" for c in("tokens","base","styles")]:
        d=f.replace(r,f"{OUT}/{s}"); os.makedirs(os.path.dirname(d),exist_ok=True); shutil.copy(f,d)
    for k,v in keep.items(): open(f"{OUT}/{s}/{k}","w").write(v)
    print(s,len(seen),sum(open(f).read().count("\n") for f in seen),sorted(os.path.relpath(f,r) for f in seen if "/ui/" in f and os.path.basename(f)[:-4] not in w.split()))
shutil.copy(f"{SRC}/LICENSE",f"{OUT}/LICENSE")
for k,v in sorted(ext.items()): print(k,sorted(v))

# ---- Fit each system beside our own stylesheet ----
FONT={"glaze":[('"Glaze Sans", "Geist"','"PP Neue Montreal", "Geist Variable", "Geist"'),('"Glaze Mono", "Geist Mono"','"PP Neue Montreal Mono", "Geist Mono Variable", "Geist Mono"')],
"quartz":[('"Quartz Sans"','"PP Neue Corp", "Mona Sans Variable"'),('--width-normal: normal','--width-normal: "wdth" 112'),('"Quartz Mono"','"Paper Mono Variable"')],
"sodium":[('"Inter Display", "Inter"','"Inter Display", "Inter Variable"')],
"lime":[('"Hanken Grotesk"','"Hanken Grotesk Variable"')]}
SIZES={"xs":"1xs","sm":"1sm","base":"1md","lg":"1lg","xl":"1xl","2xl":"12xl","3xl":"13xl"}
COLORS=("accent","accent-hover","ink","primary","surface")
PRE=r"(?:bg|text|border(?:-[trblxyse])?|ring|fill|stroke|outline|decoration|from|to|via|caret|divide)"
for s in WANT:
    d=f"{OUT}/{s}"; files=[os.path.join(a,f) for a,_,b in os.walk(d) for f in b if f.endswith((".tsx",".ts"))]
    n=0
    for f in files:
        o=t=open(f).read()
        t=re.sub(rf"(?<![\w-])({PRE})-({'|'.join(sorted(COLORS,key=len,reverse=True))})(?![\w-])",r"\1-x-\2",t)
        t=re.sub(r"(?<![\w-])text-(xs|sm|base|lg|xl|2xl|3xl)(?![\w-])",lambda m:"text-"+SIZES[m.group(1)],t)
        if len(re.findall(r"\bcn\b",t))==1: t=re.sub(r"import \{cn, ","import {",t)  # an import nothing uses, which our compiler refuses
        if t!=o: n+=1; open(f,"w").write(t)
    p=f"{d}/tokens.css"; t=open(p).read()
    t=re.sub(r"^@font-face \{.*?\}\n","",t,flags=re.M); t=re.sub(r"^@import url\(.*?\);\n","",t,flags=re.M)
    for a,b in FONT[s]:
        assert a in t,(s,a); t=t.replace(a,b)
    assert "http" not in t,s; open(p,"w").write(t)
    p=f"{d}/styles.css"; t=open(p).read()
    t=re.sub(r"^@source .*?;\n","",t,flags=re.M)
    t=t.replace('@import "./tokens.css";','@import "../reset.css";\n@reference "../../styles/names.css";\n@import "./tokens.css";',1)
    t=t.replace("source(none);\n}\n",'source(none);\n}\n@source "./";\n@source "../kit.tsx";\n@source "../../App.tsx";\n@source "../../components";\n@source "../../pages";\n@source "../../charts";\n@source "../../design-system";\n@source "../../lib";\n@source not "../../**/*.test.tsx";\n',1)
    t=re.sub(r"^@utility .*$",lambda l:re.sub(r"(?<![\w-])text-(xs|sm|base|lg|xl|2xl|3xl)(?![\w-])",lambda m:"text-"+SIZES[m.group(1)],l.group(0)),t,flags=re.M)
    t=re.sub(r"^\s*--\*: initial;\n","",t,flags=re.M)
    t=re.sub(rf"^(\s*)--color-({'|'.join(COLORS)}):",r"\1--color-x-\2:",t,flags=re.M)
    t=re.sub(r"^(\s*)--text-(xs|sm|base|lg|xl|2xl|3xl)(--line-height)?:",lambda m:f"{m.group(1)}--text-{SIZES[m.group(2)]}{m.group(3) or ''}:",t,flags=re.M)
    t=t.replace('@import "./base.css";','@import "./base.css";\n@import "./app.css";',1)
    open(p,"w").write(t); print(s,"renamed in",n,"files")
open(f"{OUT}/reset.css","w").write("/* Tailwind's own scales off, before a system's names go on. */\n@theme {\n  --*: initial;\n}\n")
p=f"{OUT}/sodium/icon.tsx"; t=open(p).read(); assert "\nfunction squared" in t; open(p,"w").write(t.replace("\nfunction squared","\nexport function squared",1))
t=open(p).read(); t=t.replace(" Funnel,"," Filter as Funnel,",1).replace("TextWrap as TextWrapGlyph","WrapText as TextWrapGlyph",1); open(p,"w").write(t)  # names in the older Lucide we have
t=open(p).read(); assert "nonScalingStroke" in t; open(p,"w").write(t.replace("nonScalingStroke","absoluteStrokeWidth"))  # the older Lucide's name for it

"""External exec boundary; stdin/stdout control FDs are 4/3, never Source logs."""
import hashlib
import json
import os
import pwd
import re
import select
import shutil
import socket
import stat
import sys

COMMIT='a53d81300e9abe77d594042b0950b1e81d79bd4f'
MODEL='gpt-6.1-sol'


def need(ok):
    if not ok:raise ValueError('prologue-refused')


def checked_directory(path):
    fd=os.open('/',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        for part in path.strip('/').split('/'):
            st=os.stat(part,dir_fd=fd,follow_symlinks=False)
            need(stat.S_ISDIR(st.st_mode) and not st.st_mode & 0o002)
            nxt=os.open(part,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd)
            held=os.fstat(nxt)
            if (st.st_dev,st.st_ino)!=(held.st_dev,held.st_ino):os.close(nxt);raise ValueError('race')
            os.close(fd);fd=nxt
        need(os.fstat(fd).st_uid==1000)
    finally:os.close(fd)


class OS:
    def identity(self,argv):
        need(socket.gethostname()=='gmahoney-test2' and os.getuid()==1000 and pwd.getpwuid(1000).pw_name=='horde')
        root=argv[2]
        need(os.getcwd()=='/home/horde')
        checked_directory(root);checked_directory(root+'/tree')
        def read(path,bound):
            fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
            try:return os.read(fd,bound)
            finally:os.close(fd)
        boot=read('/proc/sys/kernel/random/boot_id',65).decode().strip()
        need(re.fullmatch(r'[a-f0-9-]{36}',boot))
        tail=read('/proc/self/stat',4096).rsplit(b') ',1)[1].split()
        tools={}
        for role in ('bun','docker'):
            path=shutil.which(role);need(path is not None)
            path=os.path.realpath(path);checked_directory(path.rsplit('/',1)[0]) if path.startswith('/home/horde/') else None
            fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
            try:
                st=os.fstat(fd);need(stat.S_ISREG(st.st_mode) and st.st_uid in (0,1000) and not st.st_mode & 0o022 and st.st_mode & 0o111 and st.st_size<=134217728)
                digest=hashlib.sha256()
                while True:
                    block=os.read(fd,65536)
                    if not block:break
                    digest.update(block)
            finally:os.close(fd)
            tools[role]={'path':path,'sha256':digest.hexdigest()}
        return {'boot':boot,'owner':{'pid':os.getpid(),'pgid':os.getpgrp(),'sid':os.getsid(0),'start':int(tail[19]),'boot':boot,'argv_sha256':hashlib.sha256(b'\0'.join(x.encode() for x in argv)+b'\0').hexdigest()},'tools':tools}
    def send(self,frame):
        raw=(json.dumps(frame,sort_keys=True,separators=(',',':'))+'\n').encode();need(len(raw)<=8192)
        need(os.write(3,raw)==len(raw))
    def ack(self):
        need(select.select([4],[],[],60)[0]==[4])
        return os.read(4,128)
    def close(self):
        os.close(3);os.close(4)
    def execute(self,path,argv):os.execv(path,argv)


def start(argv,ops):
    need(len(argv)==7 and argv[0]=='bun' and argv[3]==COMMIT and argv[4]==MODEL and argv[5]=='scripts/ci-run.ts' and re.fullmatch(r'[0-9]{8}t[0-9]{6}z-slcodex1',argv[6]))
    root=argv[2]
    need(re.fullmatch('/home/horde/cscb-sched-lanes/'+COMMIT+r'-[a-f0-9]{16}',root) and argv[1]==root+'/kit/scripts/sched-lanes/collab1-remote.ts')
    identity=ops.identity(argv)
    frame={'type':'remote-exec-ready','root':root,'argv':argv,**identity}
    ops.send(frame)
    # ACK is tied to every frame byte, preventing a stale/wrong GO release.
    digest=hashlib.sha256((json.dumps(frame,sort_keys=True,separators=(',',':'))+'\n').encode()).hexdigest()
    need(ops.ack()==('GO '+digest+'\n').encode())
    ops.close()  # neither control descriptor reaches original Bun/native work
    ops.execute(identity['tools']['bun']['path'],argv)


if __name__=='__main__':
    try:start(sys.argv[1:],OS())
    except Exception:raise SystemExit(78)  # no native entry and no raw diagnostic

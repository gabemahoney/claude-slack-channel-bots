"""Shared preparation/runtime Git containment. Never inspect environment values."""
import os
import stat
import subprocess
from pathlib import Path


class GuardError(Exception):
    pass


def require(ok, message):
    if not ok:
        raise GuardError(message)


# These transport/authentication controls do not select a repository or index.
# HOME, SSH_AUTH_SOCK and approved on-disk credential/SSH configuration are kept.
AUTH_NAMES = frozenset({'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_SSH_VARIANT',
                        'GIT_ASKPASS', 'GIT_TERMINAL_PROMPT'})


def environment_guard(names=None):
    # Iteration sees names only. Do not copy/get/format inherited values.
    names = os.environ if names is None else names
    require(not any(name.startswith('GIT_') and name not in AUTH_NAMES for name in names),
            'Git environment override refused; no values inspected or disclosed')


def real_path(path):
    path = Path(path)
    require(path.is_absolute() and path.resolve(strict=True) == path,
            'repository physical path differs')
    require(not any(p.is_symlink() for p in [path, *path.parents]),
            'repository path contains a symbolic link')
    return path


def directory_identity(path, uid):
    path = real_path(path)
    info = path.stat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == uid,
            'repository directory ownership/type differs')
    return {'path': str(path), 'uid': info.st_uid, 'dev': info.st_dev, 'ino': info.st_ino}


def physical_binding(root, git_dir, common_dir, uid):
    environment_guard()
    require(os.getuid() == uid and os.geteuid() == uid, 'execution UID differs')
    result = {'uid': uid, 'root': directory_identity(root, uid),
              'git_dir': directory_identity(git_dir, uid),
              'common_dir': directory_identity(common_dir, uid)}
    result['index'] = str(Path(git_dir) / 'index')
    return result


class BoundGit:
    def __init__(self, bindings, *, runner=None, names=None, uid=None, physical=None):
        self.bindings = bindings
        self.runner = runner or subprocess.run
        self.names = names
        self.uid = uid or (lambda: (os.getuid(), os.geteuid()))
        self.physical = physical or directory_identity

    def _check(self, repo):
        environment_guard(self.names)
        key = str(repo)
        require(key in self.bindings, 'unbound repository refused')
        bound = self.bindings[key]
        require(bound['root']['path'] == key, 'bound repository root differs')
        require(self.uid() == (bound['uid'], bound['uid']), 'execution UID differs')
        for name in ['root', 'git_dir', 'common_dir']:
            require(self.physical(bound[name]['path'], bound['uid']) == bound[name],
                    'repository physical identity differs')
        root = Path(bound['root']['path'])
        git_dir = Path(bound['git_dir']['path'])
        common = Path(bound['common_dir']['path'])
        marker = root / '.git'
        require(not marker.is_symlink(), 'Git marker is a symbolic link')
        if marker.is_dir():
            require(marker == git_dir, 'Git directory differs')
        else:
            require(marker.is_file() and marker.stat().st_uid == bound['uid'], 'Git marker differs')
            text = marker.read_text()
            require(text.startswith('gitdir: ') and '\n' not in text.rstrip('\n'), 'Git marker differs')
            require((root / text[8:].strip()).resolve(strict=True) == git_dir, 'Git marker differs')
        common_marker = git_dir / 'commondir'
        require(not common_marker.is_symlink(), 'Git common marker is a symbolic link')
        actual_common = ((git_dir / common_marker.read_text().strip()).resolve(strict=True)
                         if common_marker.is_file() else git_dir)
        require(actual_common == common, 'Git common directory differs')
        index = Path(bound['index'])
        require(index == git_dir / 'index' and not index.is_symlink() and index.is_file()
                and index.stat().st_uid == bound['uid'], 'Git index identity differs')
        return bound

    def _command(self, bound, args):
        # Explicit root and Git directory agree with physical metadata checks.
        argv = ['git', '--no-optional-locks', '--git-dir=' + bound['git_dir']['path'],
                '--work-tree=' + bound['root']['path'], '-C', bound['root']['path'], *args]
        # Inherit approved authentication without reading/copying its values.
        return self.runner(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           cwd=bound['root']['path'], env=None)

    def bind(self, repo):
        bound = self._check(repo)
        result = self._command(bound, ['rev-parse', '--path-format=absolute', '--show-toplevel',
                                       '--absolute-git-dir', '--git-common-dir', '--git-path', 'index'])
        require(result.returncode == 0, 'Git identity observation failed')
        expected = [bound['root']['path'], bound['git_dir']['path'],
                    bound['common_dir']['path'], bound['index']]
        require(result.stdout.decode().splitlines() == expected, 'Git resolved repository identity differs')
        return bound

    def run(self, repo, *args, allowed=(0,)):
        bound = self.bind(repo)  # Recheck before every child, including archive/bundle.
        environment_guard(self.names)
        result = self._command(bound, list(args))
        require(result.returncode in allowed, 'Git command failed; stop without retry; values withheld')
        return result.returncode, result.stdout

    def read(self, repo, *args):
        return self.run(repo, *args)[1]


def destinations(git, repo, allowed):
    # get-url expands insteadOf/pushInsteadOf; --push --all includes every pushurl.
    fetch = git.read(repo, 'remote', 'get-url', '--all', 'origin').decode().splitlines()
    push = git.read(repo, 'remote', 'get-url', '--push', '--all', 'origin').decode().splitlines()
    require(len(fetch) == 1 and len(push) == 1 and fetch[0] in allowed and push[0] in allowed,
            'effective Git destination refused; values withheld')

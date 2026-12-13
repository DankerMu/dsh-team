export function AdminNavigation({
  page,
}: {
  page:
    | 'accounts'
    | 'instances'
    | 'audit'
    | 'models'
    | 'runtime'
    | 'plugins'
    | 'knowledge-base'
    | 'office'
    | 'agents';
}) {
  return (
    <div className="admin-sidebar">
      <div className="admin-sidebar-inner">
        <p className="admin-wordmark">DSH 团队平台</p>
        <nav aria-label="后台导航">
          <a href="/_platform/admin" aria-current={page === 'accounts' ? 'page' : undefined}>
            账号管理
          </a>
          <a
            href="/_platform/admin/instances"
            aria-current={page === 'instances' ? 'page' : undefined}
          >
            实例管理
          </a>
          <a href="/_platform/admin/audit" aria-current={page === 'audit' ? 'page' : undefined}>
            审计日志
          </a>
          <a href="/_platform/admin/models" aria-current={page === 'models' ? 'page' : undefined}>
            模型配置
          </a>
          <a href="/_platform/admin/runtime" aria-current={page === 'runtime' ? 'page' : undefined}>
            运行参数
          </a>
          <a href="/_platform/admin/plugins" aria-current={page === 'plugins' ? 'page' : undefined}>
            插件目录
          </a>
          <a
            href="/_platform/admin/knowledge-base"
            aria-current={page === 'knowledge-base' ? 'page' : undefined}
          >
            知识库
          </a>
          <a href="/_platform/admin/office" aria-current={page === 'office' ? 'page' : undefined}>
            Office
          </a>
          <a href="/_platform/admin/agents" aria-current={page === 'agents' ? 'page' : undefined}>
            Agent 目录
          </a>
          <a href="/_platform/account">账号设置</a>
          <a href="/">返回工作台</a>
        </nav>
      </div>
    </div>
  );
}

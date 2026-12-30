# SQLite 数据服务模板

基于 Node 内置 `node:sqlite` 的数据访问层：

- `openRepo()` 打开数据库并建表；
- `addItem(repo, name)` / `listItems(repo)`；
- 测试使用内存库，不触碰磁盘。

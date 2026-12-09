// MongoDB's localhost exception allows replica initialization and the first admin
// only while no users/roles exist. Never disable authentication or reset credentials.
const connection = new Mongo("mongodb://127.0.0.1:27017/admin?directConnection=true&serverSelectionTimeoutMS=3000")
const admin = connection.getDB("admin")
const username = process.env.MONGO_INITDB_ROOT_USERNAME
const password = process.env.MONGO_INITDB_ROOT_PASSWORD
function tryAuth(database, user, secret) {
  try { return database.auth(user, secret).ok === 1 }
  catch (error) { if (![11, 18].includes(error.code)) throw error; return false }
}
function run(database, command) {
  try { return database.runCommand(command) }
  catch (error) { if (typeof error.code !== "number") throw error; return { ok: 0, code: error.code } }
}
let authenticated = tryAuth(admin, username, password)
print("Mongo bootstrap: " + (authenticated ? "existing administrator" : "first administrator or rejected credentials"))
if (!authenticated) {
  // If the first admin already exists and credentials are wrong, every privileged
  // command below is rejected; never reconfigure or replace the existing account.
  const status = run(admin, { replSetInitiate: { _id: "rs0", members: [{ _id: 0, host: process.env.MONGO_MEMBER_HOST }] } })
  // AlreadyInitialized is legitimate after an interrupted first initialization.
  assert(status.ok === 1 || status.code === 23, "initial replica bootstrap denied or invalid (code " + status.code + ")")
  print("Mongo bootstrap: replica initialization accepted")
  for (let i = 0; i < 90 && !admin.hello().isWritablePrimary; i++) sleep(1000)
  assert(admin.hello().isWritablePrimary, "replica set never elected a primary")
  print("Mongo bootstrap: primary elected")
  admin.createUser({ user: username, pwd: password, roles: ["root"] })
  assert(tryAuth(admin, username, password), "initial admin authentication failed")
}
const config = admin.runCommand({ replSetGetConfig: 1 })
assert(config.ok === 1, "replica config lookup failed")
assert(config.config._id === "rs0", "unexpected replica set")
assert(config.config.members.length === 1, "unexpected replica member count")
assert(config.config.members[0].host === process.env.MONGO_MEMBER_HOST, "unexpected replica member hostname")
for (let i = 0; i < 90 && !admin.hello().isWritablePrimary; i++) sleep(1000)
assert(admin.hello().isWritablePrimary, "replica set never elected a primary")
const roles = ["qwerty-staging", "activitystream"].flatMap(db => ["readWrite", "dbAdmin"].map(role => ({ role, db })))
if (!admin.getUser("qwerty")) {
  admin.createUser({ user: "qwerty", pwd: process.env.MONGO_APP_PASSWORD, roles })
} else {
  const actual = admin.getUser("qwerty").roles.map(r => r.db + ":" + r.role).sort()
  assert(JSON.stringify(actual) === JSON.stringify(roles.map(r => r.db + ":" + r.role).sort()), "application role drift")
}
const app = new Mongo("mongodb://127.0.0.1:27017/admin?directConnection=true").getDB("admin")
assert(tryAuth(app, "qwerty", process.env.MONGO_APP_PASSWORD), "app credential mismatch")
print("Authenticated staging replica set ready")

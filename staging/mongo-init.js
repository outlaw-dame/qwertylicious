// Runs only inside the database container, using credentials from environment.
const admin = db.getSiblingDB("admin")
assert(admin.auth(process.env.MONGO_INITDB_ROOT_USERNAME, process.env.MONGO_INITDB_ROOT_PASSWORD).ok)
let status
try { status = admin.runCommand({ replSetGetStatus: 1 }) }
catch (error) { if (error.code !== 94) throw error; status = { code: 94 } }
if (status.code === 94) {
  assert.commandWorked(admin.runCommand({ replSetInitiate: { _id: "rs0", members: [{ _id: 0, host: process.env.MONGO_MEMBER_HOST }] } }))
} else {
  assert.commandWorked(status)
  const config = admin.runCommand({ replSetGetConfig: 1 })
  assert.commandWorked(config)
  assert.eq(config.config.members.length, 1)
  assert.eq(config.config.members[0].host, process.env.MONGO_MEMBER_HOST)
}
for (let i = 0; i < 90 && !admin.hello().isWritablePrimary; i++) sleep(1000)
assert(admin.hello().isWritablePrimary, "replica set never elected a primary")
const roles = ["qwerty-staging", "activitystream"].flatMap(db => ["readWrite", "dbAdmin"].map(role => ({ role, db })))
if (!admin.getUser("qwerty")) {
  admin.createUser({ user: "qwerty", pwd: process.env.MONGO_APP_PASSWORD, roles })
} else {
  // Do not silently reset an existing password or widen its roles.
  const actual = admin.getUser("qwerty").roles.map(r => r.db + ":" + r.role).sort()
  assert.eq(actual, roles.map(r => r.db + ":" + r.role).sort())
}
const app = new Mongo("mongodb://127.0.0.1:27017/?directConnection=true").getDB("admin")
assert(app.auth("qwerty", process.env.MONGO_APP_PASSWORD).ok, "app credential mismatch")
print("Authenticated staging replica set ready")

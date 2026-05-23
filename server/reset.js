import { resetDatabase, dbPath } from "./database.js";

const db = resetDatabase();
db.close();
console.log(`Reset and seeded database: ${dbPath}`);

// Child process for the red team: hashes one path with hashFile, prints {sha256,size,rssMb} or {error}. Run with tsx.
import { hashFile } from "../../recordFile";

hashFile(process.argv[2]!).then(
  (h) => console.log(JSON.stringify({ ...h, rssMb: Math.round(process.memoryUsage().rss / 1048576) })),
  (e) => console.log(JSON.stringify({ error: (e as Error).message })),
);

// 동시성 테스트용 자식 프로세스: 같은 문서에 버전을 n 개 추가하고 받은 번호를 JSON 한 줄로 출력한다.
// 사용: node scripts/add-version-child.js <라이브러리 폴더> <doc_id> <개수> <표시>
import { Library } from '../src/core/store.js';
import { addVersion } from '../src/core/documents.js';

const [root, docId, countArg, tag] = process.argv.slice(2);
const library = new Library(root);
const numbers = [];
for (let i = 0; i < Number(countArg); i++) {
  const r = await addVersion(library, docId, { format: 'markdown', content: `${tag}-${i}`, note: `${tag}-${i}` });
  numbers.push(r.number);
}
process.stdout.write(`${JSON.stringify({ tag, numbers })}\n`);

// 동시성 테스트용 자식 프로세스: 추천함에 서로 다른 URL 을 n 개 추가하고 만든 ID 를 JSON 한 줄로 출력한다.
// 사용: node scripts/add-inbox-child.js <라이브러리 폴더> <개수> <표시> [같은URL여부]
import { Library } from '../src/core/store.js';
import { addInboxItem } from '../src/core/inbox.js';

const [root, countArg, tag, same] = process.argv.slice(2);
const library = new Library(root);
const results = [];
for (let i = 0; i < Number(countArg); i++) {
  const url = same === 'same' ? 'https://jobs.example.com/shared-posting' : `https://jobs.example.com/${tag}/${i}`;
  results.push(await addInboxItem(library, { url, title: `${tag}-${i}`, reason: '동시성 시험' }, { agent: tag }));
}
process.stdout.write(`${JSON.stringify({ tag, results })}\n`);

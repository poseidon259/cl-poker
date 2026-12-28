# Poker Web

Texas Hold'em No-Limit nhiều người chơi trên web, chạy trên Cloudflare Workers và Durable Objects. Dùng chip ảo.

## Chạy trên máy

Cần Node.js 22 trở lên.

```sh
npm install
npm run dev
```

Mở http://localhost:8787, tạo bàn, rồi mở link bàn ở cửa sổ ẩn danh để đóng vai người chơi thứ hai. Hai tab thường của cùng một trình duyệt được tính là một người.

## Đưa lên mạng

```sh
npx wrangler login
npm run deploy
```

Lệnh deploy in ra địa chỉ web để gửi cho bạn bè.

## Test

```sh
npm test            # luật chơi
npm run test:e2e    # nhiều người chơi giả lập trên server thật chạy tại máy
npm run typecheck
```

## Tùy chỉnh

- Blind và chip ban đầu: chọn khi tạo bàn. Giới hạn nằm trong `src/config.ts`; các mức có sẵn nằm trong `public/index.html`.
- Chủ bàn (người tạo bàn) bấm Bắt đầu một lần. Nếu chủ bàn mất kết nối, người đang ngồi bấm thay được.
- Thời gian mỗi lượt (`TURN_MS`) và thời gian nghỉ giữa các ván (`BETWEEN_HANDS_MS`): trong `wrangler.jsonc`.

## Cấu trúc

- `src/engine/`: luật chơi, không phụ thuộc Cloudflare
- `src/table.ts`: một bàn chơi (Durable Object), giữ bài và đồng bộ người chơi
- `src/worker.ts`: API tạo bàn và vào bàn
- `public/`: giao diện web, không cần build

Bàn không có ai kết nối trong 24 giờ sẽ tự xóa.

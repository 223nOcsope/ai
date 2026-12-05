import { PageHeader } from "@/components/ui";
import { QueueList } from "@/components/QueueList";

export default function QueuePage() {
  return (
    <>
      <PageHeader title="Очередь обработки" subtitle="Все задачи выполняются на сервере в фоне. Неудачные задачи автоматически повторяются при временных ошибках; здесь их можно отменить или запустить заново." />
      <QueueList />
    </>
  );
}
